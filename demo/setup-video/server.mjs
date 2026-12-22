// Runs the real WakeOnMail code locally with fake accounts, plus a stage page for recording.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import worker from '../../src/worker.js';
import { makeEnv, stubFetch, fakeAI, inbound } from '../../test/helpers.js';

const SHOP = 'northpine.example';
const gmail = { forwarding: null };
stubFetch({ gmail });
const { env, sent } = makeEnv(fakeAI((_, input) => input.messages[1].content.includes('<email>')
  ? { match: true, confidence: 1 }
  : { name: 'Black hoodie restock', senders: [{ brand: 'North Pine', domain: SHOP }],
      condition: 'Does this email announce that the black hoodie is back in stock in medium?', action: 'Message me the link.', needs_subscription: false }));
const PORT = 8799;
env.PUBLIC_URL = `http://localhost:${PORT}`;

const card = (title, text, id, label, href) => `<!DOCTYPE html><meta charset="utf-8"><body style="font:18px/1.5 system-ui;display:grid;place-content:center;min-height:90vh;margin:0 60px;color:#1a0f1f">
<div style="border:2px dashed #8f7aa8;border-radius:14px;padding:28px;max-width:560px"><b style="font-size:23px">${title}</b><p>${text}</p>
<a id="${id}" href="${href}" style="display:inline-block;background:#1a0f1f;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${label}</a></div>`;

const slug = () => env.DB.sql.prepare('SELECT slug FROM users LIMIT 1').get().slug;
const extra = {
  '/_stage': () => readFileSync(new URL('stage.html', import.meta.url)),
  '/_sent': () => JSON.stringify(sent.map((m) => m.text)),
  '/_confirm': () => card('Gmail opens in a new tab', "Press Confirm on Gmail's page, then come back. (Gmail's page isn't shown in this demo.)", 'next', 'Pressed Confirm, back to setup', '/_confirmed'),
  '/_forward': async () => {
    gmail.forwarding = 'pending';
    await worker.email(inbound(`u-${slug()}@wakeonmail.com`, { from: 'forwarding-noreply@google.com', subject: 'Gmail Forwarding Confirmation',
      html: '<p>me@gmail.com has requested to automatically forward mail</p><p>click the link below to confirm the request:</p><p>https://mail.google.com/mail/vf-demo</p><p>to cancel this verification:</p><p>https://mail.google.com/mail/uf-demo</p>' }), env);
    return 'ok';
  },
  '/_shop': async () => {
    await worker.email(inbound(`u-${slug()}@wakeonmail.com`, { from: `news@${SHOP}`, subject: 'Back in stock: black hoodie', html: `<p>Medium is back.</p><a href="https://${SHOP}/products/black-hoodie">Shop</a>` }), env);
    return 'ok';
  },
};

http.createServer(async (q, r) => {
  try {
    const chunks = [];
    for await (const c of q) chunks.push(c);
    const path = q.url.split('?')[0];
    if (path === '/_confirmed') { gmail.forwarding = 'accepted'; r.writeHead(303, { location: '/setup' }); return r.end(); }
    if (path === '/_google') { r.setHeader('content-type', 'text/html'); return r.end(card('Google asks for permission', "Choose your Gmail account and <b>tick the Gmail settings box</b>. (Google's screens aren't shown in this demo.)", 'next', 'Allowed, continue', `/gmail/callback?code=x&state=${encodeURIComponent(new URL(q.url, env.PUBLIC_URL).searchParams.get('state'))}`)); }
    if (extra[path]) { const body = await extra[path](); r.setHeader('content-type', /_stage|_confirm/.test(path) ? 'text/html' : 'application/json'); return r.end(body); }
    const res = await worker.fetch(new Request(env.PUBLIC_URL + q.url, { method: q.method, headers: q.headers, ...(chunks.length && { body: Buffer.concat(chunks) }) }), env);
    const h = Object.fromEntries(res.headers);
    delete h['x-frame-options']; // the stage shows the site in a frame
    if (h.location?.startsWith('https://accounts.google.com/')) h.location = '/_google?state=' + encodeURIComponent(new URL(h.location).searchParams.get('state'));
    r.writeHead(res.status, h);
    r.end(Buffer.from(await res.arrayBuffer()));
  } catch (e) { console.error(e); r.writeHead(500); r.end(String(e)); }
}).listen(PORT, '127.0.0.1', () => console.log('ready'));
