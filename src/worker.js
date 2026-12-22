// WakeOnMail (multi-user). Mail to u-<slug>@<MAIL_DOMAIN> is checked against that user's alerts;
// a match emails their Muse the alert's saved action, and pushes to their phone if set up.
import { db } from './db.js';
import { parseEmail, storeLink, onDomain } from './mail.js';
import { prefilter, checkEmail } from './check.js';
import { push } from './notify.js';
import { mcp } from './mcp.js';
import { randomId, randomSlug, sha256, sign, verify, encrypt, decrypt } from './crypto.js';
import { authUrl, finishConnect, forwardingStatus, GmailError } from './gmail.js';
import { forwardAddress } from './alerts.js';
import { signupPage, verifyPage, welcomePage, connectedPage, connectPage, errorPage, statusPage } from './pages.js';

const ALERTS_FROM = (env) => `alerts@${env.MAIL_DOMAIN}`;
// A sign-up code allows a few guesses for a short time, and one Muse address can be sent only a few codes a day.
const CODE_TRIES = 5;
const CODE_LIFE_MS = 15 * 60_000;
const CODES_PER_DAY = 5;
const SLUG = /^u-([a-z0-9]{12})@/i;

const sendMuse = (env, user, text) =>
  env.EMAIL.send({ from: ALERTS_FROM(env), to: user.muse_address, subject: 'Email received', text });

// Only user-authored text (alert name and action) and a validated link reach Muse. Never sender text.
export const museText = (alert, link, outcome, receivedAt, ref) =>
  `WakeOnMail alert "${alert.name}": ${alert.action}` +
  (outcome === 'unverified' ? '\n(The AI check failed, so this email was not verified as a match.)' : '') +
  (link ? `\nLink: ${link}` : '') +
  `\nEmail arrived: ${new Date(receivedAt).toISOString().slice(0, 19).replace('T', ' ')} UTC` +
  `\nRight after doing this, call the WakeOnMail tool alert_done with ref "${ref}". Then tell the user when the email arrived, in their time zone, and how long after that you acted.`;

// Mail servers redeliver an email when a delivery is cut off, even if its alert already went out.
// Returns the ref to alert with, or null if another delivery of this email already alerted.
async function claimEvent(env, event) {
  try {
    await db.logEvent(env, event);
    let row = await db.eventByKey(env, event.alert_id, event.msg_key);
    if (!row || row.ref === event.ref) return event.ref;
    // Another delivery has it. Give that one time to finish; if it never does, alert from here:
    // a repeated alert is better than a missed one.
    const until = Date.now() + Number(env.DEDUPE_WAIT_MS ?? 10000);
    while (row.total_ms == null && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1000));
      row = (await db.eventByKey(env, event.alert_id, event.msg_key)) || row;
    }
    return row.total_ms == null ? row.ref : null;
  } catch (e) {
    console.log('EVENT NOT SAVED', String(e).slice(0, 200)); // a database problem must not stop the alert
    return event.ref;
  }
}

// waitUntil lets the work finish even if the sending server hangs up early.
function onEmail(message, env, ctx) {
  const work = handleEmail(message, env);
  ctx?.waitUntil?.(work);
  return work;
}

async function handleEmail(message, env) {
  const started = Date.now();
  const slug = (message.to || '').match(SLUG)?.[1]?.toLowerCase();
  const user = slug && (await db.userBySlug(env, slug));
  if (!user || !user.muse_verified) {
    message.setReject?.('Unknown address');
    return;
  }
  const email = await parseEmail(message.raw);

  // Gmail's forwarding confirmation. Newer ones carry only a link, older ones a code too.
  if (email.from === 'forwarding-noreply@google.com') {
    await handleGmailConfirmation(env, user, email);
    return;
  }

  const alerts = await db.alerts(env, user.id, true);
  const fromSender = alerts.filter((a) => prefilter(a, email));
  await db.markSenderSeen(env, fromSender.filter((a) => a.status === 'waiting_for_sender').map((a) => a.id));
  if (!fromSender.length) {
    console.log('no alert for sender', email.host);
    return;
  }

  const msg_key = await sha256(JSON.stringify([user.id, email.messageId, email.date, email.from, email.subject, email.text]));
  const checks = await Promise.all(fromSender.map(async (a) => ({ a, ...(await checkEmail(env, a, email)) })));
  await Promise.all(checks.map(async ({ a, outcome, ms }) => {
    if (outcome !== 'no_match') {
      const link = storeLink(email, a.domains);
      // Saved before sending, so a repeat delivery is caught and a fast report from Muse finds it.
      const ref = await claimEvent(env, { alert_id: a.id, outcome, check_ms: ms, ref: randomId(9), received_at: started, msg_key });
      if (!ref) {
        console.log('DUPLICATE', a.id, 'already alerted for this email');
        return;
      }
      const sends = [sendMuse(env, user, museText(a, link, outcome, started, ref))];
      if (user.ntfy_topic) sends.push(push({ ...env, NTFY_TOPIC: user.ntfy_topic }, { title: a.name, message: outcome === 'unverified' ? 'Possible match (not verified)' : 'Match', url: link }));
      const results = await Promise.allSettled(sends);
      results.forEach((r, i) => r.status === 'rejected' && console.log(i ? 'PHONE FAILED' : 'MUSE FAILED', String(r.reason)));
      if (results[0].status === 'fulfilled') await db.setEventTotal(env, ref, Date.now() - started);
    } else {
      await db.logEvent(env, { alert_id: a.id, outcome, check_ms: ms, total_ms: Date.now() - started, received_at: started, msg_key });
    }
    console.log('ALERT', a.id, outcome, `${ms}ms check`);
  }));
}

const bearer = (req) => (req.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1];
const userFromToken = async (env, token) => (token ? db.userByToken(env, await sha256(token)) : null);

async function onFetch(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/mcp' || path.startsWith('/mcp/')) {
    const user = await userFromToken(env, bearer(request) || path.slice(5));
    if (!user || !user.muse_verified) return new Response('Unauthorized', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
    return mcp(request, env, user);
  }

  if (path === '/' && request.method === 'GET') return signupPage(env);

  if (path === '/signup' && request.method === 'POST') {
    const f = await request.formData();
    const muse = String(f.get('muse') || '').trim().toLowerCase();
    if (env.SIGNUP_CODE && f.get('code') !== env.SIGNUP_CODE) return signupPage(env, 'That invite code is not valid.');
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(muse) || muse.length > 200) return signupPage(env, 'Enter a valid Muse Mail address.');
    if ((await db.recentSignups(env, muse, Date.now() - 86_400_000)) >= CODES_PER_DAY) return signupPage(env, 'Too many sign-ups for that Muse address today. Try again tomorrow.');
    const token = `wom_${randomId(24)}`;
    // Prove the Muse address is the user's: anyone could type someone else's, and that Muse trusts alerts@.
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const user = { id: randomId(12), slug: randomSlug(12), muse_address: muse, muse_code_hash: await sha256(code), token_hash: await sha256(token) };
    await db.insertUser(env, user);
    try {
      await env.EMAIL.send({ from: ALERTS_FROM(env), to: muse, subject: 'WakeOnMail verification code',
        text: `Your WakeOnMail verification code is ${code}. Only enter it if you just signed up for WakeOnMail yourself.` });
    } catch (e) {
      console.log('VERIFY SEND FAILED', String(e));
    }
    return verifyPage(token);
  }

  if (path === '/verify' && request.method === 'POST') {
    const f = await request.formData();
    const token = String(f.get('token') || '');
    const user = await userFromToken(env, token);
    if (!user) return errorPage('That token is not valid.', 401);
    if (!user.muse_verified) {
      if (!(await db.useCodeTry(env, user.id, CODE_TRIES, Date.now() - CODE_LIFE_MS))) return errorPage('That code has expired or had too many wrong guesses. Sign up again to get a new one.', 429);
      if (!user.muse_code_hash || (await sha256(String(f.get('code') || '').trim())) !== user.muse_code_hash) return verifyPage(token, 'That code is not right.');
      await db.verifyMuse(env, user.id);
    }
    return welcomePage(env, { token, forward: forwardAddress(env, user), mcpUrl: `${env.PUBLIC_URL}/mcp` });
  }

  if (path === '/connect' && request.method === 'GET') return connectPage();

  // Setup status: Gmail connection, forwarding state, and Gmail's latest confirm link if still pending.
  if (path === '/status' && request.method === 'POST') {
    const user = await userFromToken(env, String((await request.formData()).get('token') || ''));
    if (!user?.muse_verified) return errorPage('That token is not valid.', 401, { href: '/connect', label: 'Back' });
    const forward = forwardAddress(env, user);
    let forwarding = 'unknown';
    if (user.gmail_token) {
      try { forwarding = await forwardingStatus(env, user, forward); } catch (e) { console.log('STATUS forwarding check failed', String(e).slice(0, 200)); }
    }
    if (forwarding === 'accepted' && user.gmail_confirm) await db.setGmailConfirm(env, user.id, null);
    const confirmLink = forwarding !== 'accepted' && user.gmail_confirm ? await decrypt(env.TOKEN_KEY, user.gmail_confirm) : null;
    return statusPage({ gmail: user.gmail_address, forward, forwarding, confirmLink, confirmAt: user.gmail_confirm_at });
  }
  if (path === '/gmail/connect' && request.method === 'GET') return Response.redirect(new URL('/connect', url).href, 302);

  if (path === '/gmail/connect' && request.method === 'POST') {
    const user = await userFromToken(env, String((await request.formData()).get('token') || ''));
    if (!user?.muse_verified) return errorPage('That token is not valid, or the Muse address is not verified yet.', 401, RETRY);
    return Response.redirect(authUrl(env, await sign(env.TOKEN_KEY, user.id)), 302);
  }

  if (path === '/gmail/callback' && request.method === 'GET') {
    const userId = await verify(env.TOKEN_KEY, url.searchParams.get('state'));
    const user = userId && (await db.userById(env, userId));
    if (!user) return errorPage('This link expired. Start the Gmail connection again.', 400, RETRY);
    if (url.searchParams.get('error')) return errorPage('Gmail was not connected.', 400, RETRY);
    try {
      const { address, encryptedToken } = await finishConnect(env, url.searchParams.get('code'));
      await db.setGmail(env, user.id, address, encryptedToken);
      return connectedPage(forwardAddress(env, user), address);
    } catch (e) {
      return errorPage(e instanceof GmailError ? e.message : 'Gmail connection failed.', 400, RETRY);
    }
  }

  return new Response('Not found', { status: 404 });
}

const CONFIRM_HOSTS = new Set(['mail.google.com', 'mail-settings.google.com']);

// The link after "confirm the request", on Google's own host. Never the cancel link that follows it.
export function gmailConfirmLink(email) {
  const after = email.text.split(/confirm the request/i)[1];
  const url = after?.split(/cancel this verification/i)[0].match(/https:\/\/[^\s<>"')]+/)?.[0];
  try { return url && CONFIRM_HOSTS.has(new URL(url).hostname) ? url : null; } catch { return null; }
}

// Which Gmail account asked to forward here: the first words of the email.
export const gmailRequester = (email) =>
  email.text.match(/([^\s@<>]+@[^\s@<>]+)\s+has requested to automatically forward/i)?.[1]?.toLowerCase() || null;

async function handleGmailConfirmation(env, user, email) {
  const requester = gmailRequester(email);
  // Only the user's own connected Gmail may be confirmed automatically.
  const own = requester && user.gmail_address && requester === user.gmail_address.toLowerCase();
  const link = gmailConfirmLink(email);
  const code = gmailCode(email);
  if (own && link) await db.setGmailConfirm(env, user.id, await encrypt(env.TOKEN_KEY, link));
  if (own && link && user.gmail_token) {
    try {
      await fetch(link, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 WakeOnMail' } });
      if ((await forwardingStatus(env, user, forwardAddress(env, user))) === 'accepted') {
        await db.setGmailConfirm(env, user.id, null);
        await sendMuse(env, user, 'WakeOnMail setup: Gmail forwarding is confirmed. New alerts now create their Gmail filters automatically.');
        console.log('GMAIL CONFIRMATION confirmed automatically');
        return;
      }
    } catch (e) {
      console.log('GMAIL CONFIRMATION auto-confirm failed', String(e).slice(0, 200));
    }
  }
  // Otherwise hand the user what Gmail sent: the code, or Google's own confirmation link.
  const lines = ['WakeOnMail setup: Gmail asks you to confirm forwarding to your WakeOnMail address.'];
  if (requester) lines.push(`Requested by: ${requester}${user.gmail_address && !own ? ' (not the Gmail account connected to WakeOnMail; ignore this if you did not ask for it)' : ''}`);
  if (code) lines.push(`Confirmation code: ${code}. Enter it in Gmail settings > Forwarding and POP/IMAP.`);
  if (link) lines.push(`Or open this Google link while signed in to that Gmail to confirm: ${link}`);
  if (!code && !link) lines.push('The email had no code or link WakeOnMail could read. Resend the confirmation from Gmail settings.');
  await sendMuse(env, user, lines.join('\n'));
  console.log('GMAIL CONFIRMATION sent to Muse:', code ? 'code' : '', link ? 'link' : '', own ? 'own account' : 'other account');
}

// Gmail puts the code in the subject, "(#123456789) Gmail Forwarding Confirmation ...", and in the body,
// "Confirmation code: 123456789". Accept either, in case one of them changes.
export function gmailCode(email) {
  return email.subject.match(/#\s*(\d{6,12})/)?.[1]
    || email.text.match(/confirmation\s+code\s*[:：]?\s*(\d{6,12})/i)?.[1]
    || email.subject.match(/\b(\d{6,12})\b/)?.[1]
    || null;
}

const RETRY = { href: '/connect', label: 'Try connecting Gmail again' };

export default { email: onEmail, fetch: onFetch };
