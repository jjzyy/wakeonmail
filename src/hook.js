// Webhooks: POST /hook/<secret>. The secret address is the credential, and the body is untrusted, like an email.
import { db } from './db.js';
import { runAlerts } from './fire.js';
import { extractLinks } from './links.js';
import { onDomain } from './mail.js';
import { sha256, randomId } from './crypto.js';

const MAX_BYTES = 256 * 1024;
const HOUR = 3_600_000;
const EVENTS_PER_HOUR = 120; // limits what a leaked address can cost
const ALERTS_PER_HOUR = 20; // and how often it can wake Muse

const say = (status, message) => Response.json({ message }, { status });

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    if ((size += value.byteLength) > MAX_BYTES) { await reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

// JSON and forms become short "path: value" lines, so the facts fit in front of a small model.
export function readable(body, type = '') {
  const lines = [];
  const walk = (v, path) => {
    if (lines.length >= 200 || v === null || v === '') return;
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) if (k === 'html_url' || !/_url$/.test(k)) walk(x, path ? `${path}.${k}` : k);
    } else {
      lines.push(`${path || 'value'}: ${String(v).slice(0, 300)}`);
    }
  };
  if (/x-www-form-urlencoded/i.test(type)) {
    walk(Object.fromEntries(new URLSearchParams(body)), '');
    return lines.join('\n');
  }
  try { walk(JSON.parse(body), ''); return lines.join('\n'); } catch { return body; }
}

// The first link on a site the user listed, with no query text. Without listed sites, no link.
export function hookLink(text, domains) {
  if (!domains.length) return undefined;
  for (const { url } of extractLinks({ text })) {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && !u.username && !u.port && /^[\w\-./~]{1,120}$/.test(u.pathname) && domains.some((d) => onDomain(u.hostname, d))) return `https://${u.hostname}${u.pathname}`;
    } catch {}
  }
}

export async function onHook(request, env, ctx) {
  const started = Date.now();
  const alert = await db.alertByHook(env, await sha256(new URL(request.url).pathname.slice('/hook/'.length)));
  const user = alert && (await db.userById(env, alert.user_id));
  if (!user?.muse_verified) return say(404, 'No alert has this address.');
  if (request.method !== 'POST') return say(405, 'This address is ready. Send it a POST request.');

  const recent = await db.recentEvents(env, alert.id, started - HOUR);
  if (recent.n >= EVENTS_PER_HOUR || recent.alerts >= ALERTS_PER_HOUR) return say(429, 'Too many events this hour.');
  const body = await readBody(request);
  if (body === null) return say(413, 'Too large: the limit is 256 KB.');

  // Services that retry send the same delivery id. Without one, every call counts as new.
  const h = request.headers;
  const delivery = h.get('webhook-id') || h.get('x-github-delivery') || h.get('x-shopify-webhook-id') || h.get('idempotency-key') || randomId(12);
  const msg_key = await sha256(JSON.stringify([alert.id, delivery]));
  const text = readable(body, h.get('content-type') || '');
  const work = (async () => {
    await db.markSenderSeen(env, [alert.id]);
    await runAlerts(env, user, [alert], { text }, { started, msg_key, linkFor: (a) => hookLink(text, a.domains) });
  })();
  // Answer right away: many services give up after a few seconds.
  if (ctx?.waitUntil) ctx.waitUntil(work.catch((e) => console.log('HOOK FAILED', String(e).slice(0, 200))));
  else await work;
  return say(202, 'Received.');
}
