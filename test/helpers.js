// Test doubles: a D1-compatible database over node:sqlite, a scripted AI, and fetch stubs.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

export function fakeD1() {
  const sql = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) sql.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => sql.prepare(q).run(...args),
  });
  return { prepare: (q) => stmt(q), sql };
}

// answer(model, input) returns the model's JSON object, or throws to simulate failure.
export const fakeAI = (answer) => {
  const calls = [];
  return { calls, run: async (model, input) => { calls.push({ model, input }); return { response: await answer(model, input) }; } };
};

// Routes fetch by URL substring. DNS says every domain exists unless listed in `missing`.
export function stubFetch({ missing = [], gmail = {} } = {}) {
  const log = [];
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    log.push({ url, init });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (url.includes('dns-query')) {
      const name = new URL(url).searchParams.get('name');
      return json({ Status: missing.includes(name) ? 3 : 0, Answer: missing.includes(name) ? [] : [{ data: 'x' }] });
    }
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'at', refresh_token: 'rt', scope: 'gmail.settings.basic', id_token: `x.${btoa(JSON.stringify({ email: 'me@gmail.com' }))}.x` });
    // Google's confirmation link: opening it accepts forwarding when gmail.confirmOnOpen is set.
    if (url.startsWith('https://mail.google.com/')) { if (gmail.confirmOnOpen) gmail.forwarding = 'accepted'; return { ok: true, status: 200, text: async () => '<p>Confirmed</p>' }; }
    if (url.includes('/forwardingAddresses/')) return gmail.forwarding ? json({ verificationStatus: gmail.forwarding }) : json({}, 404);
    if (url.endsWith('/filters') && init.method === 'POST') return json({ id: 'filter-1' });
    if (url.includes('/filters/') && init.method === 'DELETE') return { ok: true, status: 204 };
    if (url.includes('ntfy')) return json({});
    // store homepages, for the brand check
    const pages = { 'https://thirteen.co': '<title>Thirteen Coffee</title>', 'https://shop-x.com': '<meta property="og:site_name" content="Kith"><title>Home</title>' };
    if (url in pages) return { ok: true, status: 200, text: async () => pages[url] };
    if (/^https:\/\/[^/]+$/.test(url)) return { ok: true, status: 200, text: async () => '<title>Store</title>' };
    throw new Error('unexpected fetch ' + url);
  };
  return log;
}

export function makeEnv(ai) {
  const sent = [];
  return {
    env: {
      DB: fakeD1(), AI: ai, MAIL_DOMAIN: 'wakeonmail.com', PUBLIC_URL: 'https://w.example',
      TOKEN_KEY: 'test-key', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs',
      EMAIL: { send: async (m) => { sent.push(m); } },
    },
    sent,
  };
}

export const raw = ({ from, name = 'Shop', subject, html = '<p>hi</p>' }) =>
  `From: ${name} <${from}>\r\nSubject: ${subject}\r\nContent-Type: text/html\r\n\r\n${html}`;

export const inbound = (to, mail) => {
  const m = { to, raw: raw(mail), rejected: null };
  m.setReject = (r) => { m.rejected = r; };
  return m;
};
