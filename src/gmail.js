// Gmail API: create and delete the same filters as Gmail's "Create filter" dialog.
// Scope gmail.settings.basic. Google doesn't let the API add a forwarding address for
// personal accounts, so the user adds theirs once by hand; filters are automatic after that.
import { encrypt, decrypt } from './crypto.js';

const SCOPE = 'openid email https://www.googleapis.com/auth/gmail.settings.basic';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me/settings';

export class GmailError extends Error {}

export const redirectUri = (env) => `${env.PUBLIC_URL}/gmail/callback`;

export const authUrl = (env, state) =>
  'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env), response_type: 'code',
    scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  });

async function token(env, params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new GmailError(`Google sign-in failed: ${j.error || r.status}`);
  return j;
}

// Returns { address, encryptedToken } for the users table.
export async function finishConnect(env, code) {
  const j = await token(env, { code, grant_type: 'authorization_code', redirect_uri: redirectUri(env) });
  if (!j.refresh_token) throw new GmailError('Google did not grant offline access; connect again.');
  if (!String(j.scope || '').includes('gmail.settings.basic')) throw new GmailError('Google did not give WakeOnMail the Gmail settings permission. Connect again, and on Google\'s screen tick the box next to that permission before pressing Continue.');
  // The ID token comes straight from Google's token endpoint over TLS, so its payload can be read as is.
  const claims = JSON.parse(atob(j.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  return { address: String(claims.email || '').toLowerCase(), encryptedToken: await encrypt(env.TOKEN_KEY, j.refresh_token) };
}

async function api(env, user, path, init = {}) {
  if (!user.gmail_token) throw new GmailError('Gmail is not connected.');
  const { access_token } = await token(env, { grant_type: 'refresh_token', refresh_token: await decrypt(env.TOKEN_KEY, user.gmail_token) });
  const r = await fetch(API + path, {
    ...init, headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json', ...init.headers },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new GmailError(`Gmail returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? {} : r.json();
}

// 'accepted' once the user has confirmed the forwarding address in Gmail; 'pending' or 'missing' before.
export async function forwardingStatus(env, user, address) {
  const r = await api(env, user, `/forwardingAddresses/${encodeURIComponent(address)}`);
  return r?.verificationStatus || 'missing';
}

export async function createFilter(env, user, query, forward) {
  const r = await api(env, user, '/filters', { method: 'POST', body: JSON.stringify({ criteria: { query }, action: { forward } }) });
  return r.id;
}

export const deleteFilter = (env, user, id) => api(env, user, `/filters/${encodeURIComponent(id)}`, { method: 'DELETE' });
