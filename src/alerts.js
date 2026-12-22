// What a user can do with alerts. The MCP tools and the HTTP API both call these.
import { db } from './db.js';
import { randomId, sha256, encrypt, decrypt } from './crypto.js';
import { compileRequest, validate, domainExists, AlertError } from './compile.js';
import { checkEmail } from './check.js';
import * as gmail from './gmail.js';

const MAX_ALERTS = 25;
export const forwardAddress = (env, user) => `u-${user.slug}@${env.MAIL_DOMAIN}`;

const manualFilter = (env, user, query) =>
  `In Gmail, search for ${query}, then Show search options > Create filter > Forward it to ${forwardAddress(env, user)}.`;

async function gmailReady(env, user) {
  if (!user.gmail_token) return { ready: false, next: `Email alerts need Gmail. Open ${env.PUBLIC_URL}/setup and follow "Add email alerts" so filters are created for you.` };
  const status = await gmail.forwardingStatus(env, user, forwardAddress(env, user));
  if (status === 'accepted') return { ready: true };
  return {
    ready: false,
    next: `One-time step: in Gmail settings > Forwarding and POP/IMAP, add ${forwardAddress(env, user)} as a forwarding address. ` +
      `After a minute, open ${env.PUBLIC_URL}/setup and use the "Confirm forwarding" button. (Status now: ${status}.)`,
  };
}

// Step 1: turn the request into a proposed alert. Nothing is saved.
export async function previewAlert(env, user, { request, domains, keywords, source }) {
  const overrides = { source };
  if (domains?.length) overrides.domains = domains;
  if (keywords) overrides.keywords = keywords;
  const alert = await compileRequest(env, request, overrides);
  if (alert.source === 'webhook') {
    return {
      alert,
      checks: alert.condition || 'Every event that arrives will alert, with no AI check.',
      next: 'Show this to the user. If they agree, call create_alert with this alert. It returns a private web address to paste into the other service\'s webhook settings.',
    };
  }
  const g = await gmailReady(env, user);
  return {
    alert,
    gmail_filter: g.ready ? `Will be created: ${alert.gmail_query}` : manualFilter(env, user, alert.gmail_query),
    ...(g.next && { setup_needed: g.next }),
    next: alert.needs_subscription
      ? 'Before saving, make sure the sender will email the user (e.g. tap "Notify me" on the product page with their Gmail address), then call create_alert with this alert and a subscription.'
      : 'Show this to the user. If they agree, call create_alert with this alert.',
  };
}

// Step 2: save the alert the user agreed to, and create its Gmail filter.
export async function createAlert(env, user, { request, alert: proposed, subscription }) {
  if ((await db.countAlerts(env, user.id)) >= MAX_ALERTS) throw new AlertError(`You have ${MAX_ALERTS} alerts, the most allowed. Delete one first.`);
  const a = validate(proposed || {});
  for (const d of a.domains) if (!(await domainExists(d))) throw new AlertError(`${d} doesn't look like a real email domain.`);
  if (a.needs_subscription && !subscription?.store_url) {
    throw new AlertError('This alert depends on the sender emailing the user. Sign up first (e.g. "Notify me" on the product page), then pass subscription: { store_url, product_url, evidence }.');
  }
  if (a.source === 'webhook') return createHook(env, user, request, a);
  const sub = subscription && {
    store_url: String(subscription.store_url || '').slice(0, 300),
    product_url: String(subscription.product_url || '').slice(0, 300) || undefined,
    evidence: String(subscription.evidence || '').slice(0, 300) || undefined,
    signed_up_at: subscription.signed_up_at || new Date().toISOString(),
  };

  const g = await gmailReady(env, user);
  let filterId = null;
  if (g.ready) filterId = await gmail.createFilter(env, user, a.gmail_query, forwardAddress(env, user));

  const row = {
    id: randomId(8), user_id: user.id, request: String(request || a.name).slice(0, 1000), ...a,
    gmail_filter_id: filterId, subscription: sub, status: 'waiting_for_sender', fail_open: true,
  };
  await db.insertAlert(env, row);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    gmail_filter: filterId ? 'created' : manualFilter(env, user, a.gmail_query),
    note: 'Status changes to sender_seen when the first email from this sender reaches WakeOnMail. Until then, nothing proves the sender will email this inbox.',
  };
}

const hookUrl = (env, secret) => `${env.PUBLIC_URL}/hook/${secret}`;

async function createHook(env, user, request, a) {
  const secret = `whk_${randomId(24)}`;
  const row = {
    id: randomId(8), user_id: user.id, request: String(request || a.name).slice(0, 1000), ...a,
    status: 'waiting_for_sender', fail_open: true, hook_hash: await sha256(secret), hook_secret: await encrypt(env.TOKEN_KEY, secret),
  };
  await db.insertAlert(env, row);
  return {
    id: row.id,
    name: row.name,
    status: 'waiting_for_first_event',
    webhook_url: hookUrl(env, secret),
    next: 'Give the user webhook_url to paste into the other service\'s webhook settings (method POST, JSON if it asks). Anyone with this address can trigger the alert, so tell them to keep it private.',
  };
}

const STATUS_HOOK = { waiting_for_sender: 'waiting_for_first_event', sender_seen: 'receiving_events' };

export async function listAlerts(env, user) {
  const alerts = await db.alerts(env, user.id);
  return Promise.all(alerts.map(async (a) => ({
    id: a.id, name: a.name, type: a.source, enabled: !!a.enabled,
    status: a.source === 'webhook' ? STATUS_HOOK[a.status] : a.status,
    condition: a.condition || 'every event', action: a.action,
    ...(a.source === 'webhook'
      ? { webhook_url: hookUrl(env, await decrypt(env.TOKEN_KEY, a.hook_secret)) }
      : { senders: a.domains, gmail_filter: a.gmail_filter_id ? 'created' : 'manual' }),
    waiting_since: a.status === 'waiting_for_sender' ? new Date(a.created_at).toISOString() : undefined,
    ...(await db.stats(env, a.id)),
  })));
}

export async function deleteAlert(env, user, id) {
  const a = await db.alert(env, user.id, id);
  if (!a) throw new AlertError('No alert with that id.');
  if (a.gmail_filter_id && user.gmail_token) {
    try { await gmail.deleteFilter(env, user, a.gmail_filter_id); } catch (e) { console.log('filter delete failed', String(e)); }
  }
  await db.deleteAlert(env, user.id, id);
  return { deleted: a.name };
}

// Try an alert's AI check on a sample email, without sending anything.
export async function testAlert(env, user, { id, from, subject, body }) {
  const a = await db.alert(env, user.id, id);
  if (!a) throw new AlertError('No alert with that id.');
  if (a.source === 'webhook') {
    const r = await checkEmail(env, a, { text: `${subject || ''}\n${body || ''}` });
    return { would_alert: r.outcome !== 'no_match', outcome: r.outcome, check_ms: r.ms };
  }
  from = String(from || '').toLowerCase();
  const email = { from, host: from.split('@').pop(), name: '', subject: String(subject || ''), text: String(body || ''), html: '' };
  const onSender = a.domains.some((d) => email.host === d || email.host.endsWith('.' + d));
  if (!onSender) return { would_alert: false, reason: `Sender is not one of ${a.domains.join(', ')}, so the Gmail filter would not forward it.` };
  const r = await checkEmail(env, a, email);
  return { would_alert: r.outcome !== 'no_match', outcome: r.outcome, check_ms: r.ms };
}

const spell = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const part = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  return m ? `${part(m, 'minute')} ${part(s % 60, 'second')}` : part(s, 'second');
};

const doneResult = (alert, from, to) =>
  ({ alert, arrived: new Date(from).toISOString(), action_done: new Date(to).toISOString(), took: spell(to - from) });

// Muse reports that it carried out an alert's action. The server's clock does the timing.
export async function alertDone(env, user, { ref }) {
  ref = String(ref || '');
  const p = ref && (await db.finishPractice(env, user.id, ref));
  if (p) return doneResult('Practice', p.practice_sent_at, p.practice_done_at);
  await db.markDone(env, user.id, ref);
  const e = await db.eventByRef(env, user.id, ref);
  if (!e?.done_at) throw new AlertError('No alert with that ref.');
  return doneResult(e.name, e.received_at, e.done_at);
}
