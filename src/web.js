// Web routes: sign-in, the setup page, Google's callback, and the connector.
import { db } from './db.js';
import { mcp } from './mcp.js';
import { randomId, randomSlug, sha256, sign, verify, decrypt } from './crypto.js';
import { authUrl, finishConnect, forwardingStatus, GmailError } from './gmail.js';
import { forwardAddress } from './alerts.js';
import { alertsFrom, sendMuse, museText } from './muse.js';
import { signinPage, verifyPage, tokenPage, setupPage, errorPage } from './pages.js';

// A code allows a few guesses for a short time, and one Muse address can be sent only a few a day.
const CODE_TRIES = 5;
const CODE_LIFE_MS = 15 * 60_000;
const CODES_PER_DAY = 10;
const SESSION_SEC = 30 * 86_400;
const PRACTICE_GAP_MS = 20_000;

const bearer = (req) => (req.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1];
const userFromToken = async (env, token) => (token ? db.userByToken(env, await sha256(token)) : null);

// Signed values carry their purpose, so one kind can't be used as another.
const seal = (env, purpose, id, ttl) => sign(env.TOKEN_KEY, `${purpose}:${id}`, ttl);
const unseal = async (env, purpose, signed) => {
  const v = await verify(env.TOKEN_KEY, signed);
  return v?.startsWith(`${purpose}:`) ? v.slice(purpose.length + 1) : null;
};

const cookie = (value, age) => `__Host-wom=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
const go = (path, headers = {}) => new Response(null, { status: 303, headers: { location: path, 'cache-control': 'no-store', ...headers } });

async function sessionUser(request, env) {
  const c = (request.headers.get('cookie') || '').match(/(?:^|;\s*)__Host-wom=([^;]+)/)?.[1];
  const id = c && (await unseal(env, 'session', c));
  const user = id && (await db.userById(env, id));
  return user?.muse_verified ? user : null;
}

// Changes when setup moves forward, so the open page knows to refresh.
const setupState = (u, alerts) => [alerts > 0, !!u.mcp_seen_at, u.practice_sent_at || 0, u.practice_done_at || 0, u.gmail_address || '', u.gmail_confirm_at || 0].join('|');

async function showSetup(env, user, notice) {
  const forward = forwardAddress(env, user);
  const alerts = await db.countAlerts(env, user.id);
  let forwarding = 'missing';
  if (user.gmail_token) {
    try { forwarding = await forwardingStatus(env, user, forward); } catch (e) {
      forwarding = 'unknown';
      console.log('SETUP forwarding check failed', String(e).slice(0, 200));
    }
  }
  if (forwarding === 'accepted' && user.gmail_confirm) {
    await db.setGmailConfirm(env, user.id, null);
    user = { ...user, gmail_confirm: null, gmail_confirm_at: null };
  }
  const confirmLink = forwarding !== 'accepted' && user.gmail_confirm ? await decrypt(env.TOKEN_KEY, user.gmail_confirm) : null;
  return setupPage(env, { user, forward, forwarding, confirmLink, alerts, state: setupState(user, alerts), notice });
}

async function signup(request, env) {
  const f = await request.formData();
  const muse = String(f.get('muse') || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(muse) || muse.length > 200) return signinPage(env, 'Enter a valid Muse Mail address.');
  if (env.SIGNUP_CODE && f.get('code') !== env.SIGNUP_CODE && !(await db.userByMuse(env, muse))) return signinPage(env, 'New accounts need a valid invite code.');
  if ((await db.countCodes(env, muse, Date.now() - 86_400_000)) >= CODES_PER_DAY) return signinPage(env, 'Too many codes for that Muse address today. Try again tomorrow.');
  // Prove the Muse address is the user's: anyone could type someone else's, and that Muse trusts alerts@.
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  const id = randomId(12);
  await db.insertCode(env, { id, muse_address: muse, code_hash: await sha256(`${id}:${code}`) });
  try {
    await env.EMAIL.send({ from: alertsFrom(env), to: muse, subject: 'WakeOnMail verification code',
      text: `Your WakeOnMail verification code is ${code}. Only enter it if you are signing in to WakeOnMail yourself.` });
  } catch (e) {
    console.log('VERIFY SEND FAILED', String(e));
    return signinPage(env, "Couldn't send a code to that Muse address. Check it and try again.");
  }
  return verifyPage(await seal(env, 'code', id, CODE_LIFE_MS / 1000));
}

async function enterCode(request, env) {
  const f = await request.formData();
  const signed = String(f.get('id') || '');
  const id = await unseal(env, 'code', signed);
  const row = id && (await db.tryCode(env, id, CODE_TRIES, Date.now() - CODE_LIFE_MS));
  if (!row) return errorPage('That code has expired or had too many wrong guesses. Start again to get a new one.', 429);
  if ((await sha256(`${id}:${String(f.get('code') || '').trim()}`)) !== row.code_hash) return verifyPage(signed, 'That code is not right.');
  if (!(await db.useCode(env, id))) return errorPage('That code was already used. Start again to get a new one.');
  let user = await db.userByMuse(env, row.muse_address);
  if (!user) {
    // The random token hash matches nothing; a real token is made on the setup page.
    user = { id: randomId(12), slug: randomSlug(12), muse_address: row.muse_address, muse_verified: true, token_hash: await sha256(randomId(24)) };
    await db.insertUser(env, user);
  }
  return go('/setup', { 'set-cookie': cookie(await seal(env, 'session', user.id, SESSION_SEC), SESSION_SEC) });
}

async function practice(env, user) {
  const ref = randomId(9);
  if (!(await db.startPractice(env, user.id, ref, Date.now() - PRACTICE_GAP_MS))) return showSetup(env, user, 'Give Muse a few seconds before sending another.');
  try {
    await sendMuse(env, user, museText({ name: 'Practice', action: 'Message me "WakeOnMail is working".' }, null, 'match', Date.now(), ref));
  } catch (e) {
    console.log('PRACTICE SEND FAILED', String(e));
    return showSetup(env, user, "Couldn't reach your Muse address just now. Try again in a minute.");
  }
  return go('/setup');
}

export async function web(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const get = request.method === 'GET';
  const post = request.method === 'POST';

  if (path === '/mcp' || path.startsWith('/mcp/')) {
    const user = await userFromToken(env, bearer(request) || path.slice(5));
    if (!user?.muse_verified) return new Response('Unauthorized', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
    if (!user.mcp_seen_at) await db.mcpSeen(env, user.id);
    return mcp(request, env, user);
  }

  if (path === '/signup' && post) return signup(request, env);
  if (path === '/verify' && post) return enterCode(request, env);
  if (path === '/connect' && get) return go('/setup'); // the old address of this page

  const user = await sessionUser(request, env);
  if (path === '/' && get) return user ? go('/setup') : signinPage(env);

  // Google sends the user back here. The signed-in user must be the one who started, or someone could
  // trick another person into connecting their Gmail to the wrong account.
  if (path === '/gmail/callback' && get) {
    const retry = { href: '/setup', label: 'Back to setup' };
    const started = await unseal(env, 'google', url.searchParams.get('state'));
    if (!user || started !== user.id) return errorPage('This link expired. Start the Gmail connection again.', 400, retry);
    if (url.searchParams.get('error')) return errorPage('Gmail was not connected.', 400, retry);
    try {
      const { address, encryptedToken } = await finishConnect(env, url.searchParams.get('code'));
      await db.setGmail(env, user.id, address, encryptedToken);
      return go('/setup');
    } catch (e) {
      return errorPage(e instanceof GmailError ? e.message : 'Gmail connection failed.', 400, retry);
    }
  }

  const known = { '/setup': get, '/setup/state': get, '/token': post, '/practice': post, '/gmail/connect': post, '/signout': post };
  if (!known[path]) return path in known ? go('/setup') : new Response('Not found', { status: 404 });
  if (!user) return path === '/setup/state' ? new Response(null, { status: 401 }) : go('/');

  if (path === '/setup') return showSetup(env, user);
  if (path === '/setup/state') return Response.json({ state: setupState(user, await db.countAlerts(env, user.id)) }, { headers: { 'cache-control': 'no-store' } });
  if (path === '/practice') return practice(env, user);
  if (path === '/gmail/connect') return go(authUrl(env, await seal(env, 'google', user.id)));
  if (path === '/signout') return go('/', { 'set-cookie': cookie('', 0) });
  const token = `wom_${randomId(24)}`;
  await db.setToken(env, user.id, await sha256(token));
  return tokenPage(token, `${env.PUBLIC_URL}/mcp`);
}
