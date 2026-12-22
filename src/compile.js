// Turns a user's plain-English request into an alert: who sends the email, a broad Gmail
// query that forwards candidates, the yes/no condition for the AI check, and the action for Muse.
// The model only proposes fields; everything is validated, and the Gmail query is built here, not by the model.
import { runJson, MODELS } from './ai.js';

const SYSTEM = `You set up email alerts. The user describes, in their own words, an email they expect
and what their assistant should do when it arrives. Return JSON with:
- name: 2 to 6 words naming the alert.
- senders: who sends the email, as a list of {brand, domain}: the brand's exact name and its main website
  domain, like {"brand": "Stussy", "domain": "stussy.com"}. Subdomains such as mailer.stussy.com are covered
  automatically. If the user names no sender and you cannot tell who sends it, return an empty list.
- condition: one yes/no question a reader could answer from a single email. It must ask whether the email
  announces the event the user cares about, including their specifics (item, size, price, route...).
  Good: "Does this email announce that the Stüssy Bone Thermal is back in stock, in medium or without saying which sizes?"
  Good: "Does this email offer a round-trip flight to Tokyo for under $300?"
  Bad: "Does this email contain a link to the product?" (a link alone is not the event).
  Start with "Does this email".
- action: what the assistant should do when it matches, in the user's own words. If they did not say,
  use "Message me with the link."
- needs_subscription: true if the user must first sign up with the sender (e.g. a back-in-stock
  "notify me" button, a price alert) for such emails to be sent at all.
Answer with JSON only.`;

// For webhooks there is no sender to find: the service calls the alert's own address.
const SYSTEM_HOOK = `You set up alerts that fire when another service calls a webhook. The user describes, in their own
words, the event they expect and what their assistant should do. Return JSON with:
- name: 2 to 6 words naming the alert.
- condition: one yes/no question a reader could answer from the event's data, including the user's specifics.
  Start with "Does this event". Example: "Does this event report a payment of more than $500?"
  Use an empty string if the user wants every event that arrives.
- action: what the assistant should do, in the user's own words. If they did not say, use "Message me."
Answer with JSON only.`;

const SCHEMA_HOOK = {
  type: 'object',
  properties: { name: { type: 'string' }, condition: { type: 'string' }, action: { type: 'string' } },
  required: ['name', 'condition', 'action'],
};

const SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    senders: {
      type: 'array',
      items: { type: 'object', properties: { brand: { type: 'string' }, domain: { type: 'string' } }, required: ['brand', 'domain'] },
    },
    condition: { type: 'string' },
    action: { type: 'string' },
    needs_subscription: { type: 'boolean' },
  },
  required: ['name', 'senders', 'condition', 'action', 'needs_subscription'],
};

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
// Words and spaces only: no quotes, brackets, colons or minus signs, so a keyword can't become a Gmail operator.
const WORD = /^[\p{L}\p{N}][\p{L}\p{N} &'.$%]{0,38}$/u;

export class AlertError extends Error {}

export function cleanDomain(d) {
  d = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^[^@]*@/, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
  return HOST.test(d) ? d : null;
}

// Gmail search syntax: from:(a.com OR b.com) {"back in stock" restock}. Braces mean OR.
export function gmailQuery(domains, keywords) {
  const from = `from:(${domains.join(' OR ')})`;
  if (!keywords.length) return from;
  return `${from} {${keywords.map((k) => (k.includes(' ') ? `"${k}"` : k)).join(' ')}}`;
}

export function validate(p) {
  const text = (v, max, field) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    if (!s) throw new AlertError(`The alert needs a ${field}.`);
    if (s.length > max) throw new AlertError(`The ${field} is too long (over ${max} characters).`);
    return s;
  };
  const domains = [...new Set((p.domains || []).map(cleanDomain).filter(Boolean))];
  const webhook = p.source === 'webhook';
  if (!webhook && !domains.length) throw new AlertError('Which sender should this watch? Name the store or website the email comes from.');
  if (domains.length > 5) throw new AlertError('An alert can watch at most 5 senders; split it into separate alerts.');
  const keywords = [...new Set((p.keywords || []).map((k) => String(k).trim().toLowerCase()).filter((k) => WORD.test(k)))].slice(0, 4);
  if (webhook) {
    return {
      source: 'webhook', name: text(p.name, 60, 'name'), domains, keywords: [],
      condition: String(p.condition ?? '').trim() ? text(p.condition, 300, 'condition') : '',
      action: text(p.action, 500, 'action'), needs_subscription: false, gmail_query: '',
    };
  }
  return {
    source: 'email',
    name: text(p.name, 60, 'name'),
    domains,
    keywords,
    condition: text(p.condition, 300, 'condition'),
    action: text(p.action, 500, 'action'),
    needs_subscription: !!p.needs_subscription,
    gmail_query: gmailQuery(domains, keywords),
  };
}

// Is the domain real and able to receive or send mail? A hallucinated domain fails here.
export async function domainExists(domain) {
  for (const type of ['MX', 'TXT', 'A']) {
    try {
      const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, {
        headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(3000),
      });
      const j = await r.json();
      if (j.Status === 0 && j.Answer?.length) return true;
    } catch {}
  }
  return false;
}

const STOP = new Set(['by', 'the', 'and', 'of', 'co', 'inc', 'llc', 'ltd', 'store', 'shop', 'official', 'studio', 'studios']);
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const brandWords = (brand) => norm(brand).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));

async function siteName(domain) {
  try {
    const r = await fetch(`https://${domain}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5000), redirect: 'follow' });
    const html = (await r.text()).slice(0, 200000);
    const og = html.match(/property=["']og:site_name["'][^>]*content=["']([^"']*)/i)?.[1] || html.match(/content=["']([^"']*)["'][^>]*property=["']og:site_name/i)?.[1];
    return `${og || ''} ${html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''}`;
  } catch {
    return '';
  }
}

// Does this domain belong to the brand? Its name is in the domain (stussy.com), or the site names itself
// with it (blanksbythirteen.com: "Blanks by Thirteen Studios"). Stops a confident wrong guess like thirteen.co.
export async function belongsTo(brand, domain) {
  const words = brandWords(brand);
  if (!words.length) return false;
  const label = norm(domain).replace(/[^a-z0-9.]/g, '');
  if (words.every((w) => label.includes(w))) return true;
  const name = norm(await siteName(domain)).replace(/[^a-z0-9]+/g, ' ');
  return words.every((w) => name.includes(w));
}

// The model's domain if it checks out, else the obvious one (brandname.com), else nothing.
export async function resolveSender({ brand, domain }) {
  const full = norm(brand).replace(/[^a-z0-9]+/g, ''); // "Blanks by Thirteen" -> blanksbythirteen
  for (const d of [cleanDomain(domain), cleanDomain(full + '.com'), cleanDomain(brandWords(brand).join('') + '.com')]) {
    if (d && (await domainExists(d)) && (await belongsTo(brand, d))) return d;
  }
  return null;
}

// overrides: fields the user corrected in the preview (e.g. domains), applied before validation.
// Search keywords only ever come from the user: a missed email is worse than an extra AI check.
export async function compileRequest(env, request, overrides = {}) {
  request = String(request || '').trim();
  if (request.length < 8 || request.length > 1000) throw new AlertError('Describe the alert in a sentence or two (under 1000 characters).');
  const webhook = overrides.source === 'webhook';
  let proposed;
  try {
    proposed = await runJson(env, MODELS.compile(env), {
      system: webhook ? SYSTEM_HOOK : SYSTEM, user: `Request: ${request}`, schema: webhook ? SCHEMA_HOOK : SCHEMA, maxTokens: 400, timeoutMs: 20000,
    });
  } catch (e) {
    throw new AlertError('Could not read that request right now; try again in a minute.');
  }
  if (webhook) return validate({ ...proposed, source: 'webhook', domains: overrides.domains || [] });
  let domains = overrides.domains;
  if (!domains?.length) {
    const senders = (proposed?.senders || []).slice(0, 5);
    if (!senders.length) throw new AlertError('Which sender should this watch? Name the store or website the email comes from.');
    domains = [];
    const unknown = [];
    for (const s of senders) {
      const d = await resolveSender(s);
      d ? domains.push(d) : unknown.push(s.brand || s.domain);
    }
    if (unknown.length) throw new AlertError(`Couldn't confirm the website for ${unknown.join(', ')}. Give its website (like stussy.com) and try again.`);
  }
  const alert = validate({ ...proposed, keywords: overrides.keywords || [], domains });
  const missing = [];
  for (const d of alert.domains) if (!(await domainExists(d))) missing.push(d);
  if (missing.length) throw new AlertError(`These senders don't look like real email domains: ${missing.join(', ')}. Give the store's website instead.`);
  return alert;
}
