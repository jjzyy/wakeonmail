// Small Web Crypto helpers. Work the same in Workers and Node 20+.
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const randomId = (bytes = 16) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));

// Lowercase letters and digits only, so it is safe in an email address.
export const randomSlug = (len = 12) => {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(len))].map((b) => abc[b % abc.length]).join('');
};

export const sha256 = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));

const hmacKey = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

// Signed, expiring value, used for the OAuth state.
export async function sign(secret, value, ttlSec = 600) {
  const body = `${value}.${Math.floor(Date.now() / 1000) + ttlSec}`;
  return `${body}.${b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)))}`;
}
export async function verify(secret, signed) {
  const i = (signed || '').lastIndexOf('.');
  if (i < 0) return null;
  const body = signed.slice(0, i);
  let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64u(signed.slice(i + 1)), enc.encode(body)); } catch {}
  const j = body.lastIndexOf('.');
  if (!ok || +body.slice(j + 1) < Date.now() / 1000) return null;
  return body.slice(0, j);
}

const aesKey = async (secret) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(secret)), 'AES-GCM', false, ['encrypt', 'decrypt']);
export async function encrypt(secret, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(text));
  return `${b64u(iv)}.${b64u(ct)}`;
}
export async function decrypt(secret, data) {
  const [iv, ct] = data.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await aesKey(secret), unb64u(ct)));
}
