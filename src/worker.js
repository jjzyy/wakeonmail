// WakeOnMail. Email to u-<slug>@<MAIL_DOMAIN> and webhooks to /hook/<secret> are checked against the user's
// alerts; a match wakes their Muse with the alert's saved action.
import { db } from './db.js';
import { parseEmail, storeLink } from './mail.js';
import { prefilter } from './check.js';
import { runAlerts } from './fire.js';
import { sha256, encrypt } from './crypto.js';
import { forwardingStatus } from './gmail.js';
import { forwardAddress } from './alerts.js';
import { sendMuse } from './muse.js';
import { onHook } from './hook.js';
import { web } from './web.js';

const SLUG = /^u-([a-z0-9]{12})@/i;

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

  const alerts = (await db.alerts(env, user.id, true)).filter((a) => a.source === 'email' && prefilter(a, email));
  await db.markSenderSeen(env, alerts.filter((a) => a.status === 'waiting_for_sender').map((a) => a.id));
  if (!alerts.length) {
    console.log('no alert for sender', email.host);
    return;
  }
  const msg_key = await sha256(JSON.stringify([user.id, email.messageId, email.date, email.from, email.subject, email.text]));
  await runAlerts(env, user, alerts, email, { started, msg_key, linkFor: (a) => storeLink(email, a.domains) });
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

const onFetch = (request, env, ctx) =>
  new URL(request.url).pathname.startsWith('/hook/') ? onHook(request, env, ctx) : web(request, env);

export default { email: onEmail, fetch: onFetch };
