// All D1 access. Rows come back with JSON columns parsed.
const ALERT_JSON = ['domains', 'keywords', 'subscription'];
const parse = (row) => {
  if (!row) return row;
  for (const k of ALERT_JSON) if (k in row && typeof row[k] === 'string') row[k] = JSON.parse(row[k]);
  return row;
};

export const db = {
  userByToken: (env, hash) => env.DB.prepare('SELECT * FROM users WHERE token_hash = ?').bind(hash).first(),
  userBySlug: (env, slug) => env.DB.prepare('SELECT * FROM users WHERE slug = ?').bind(slug).first(),
  userById: (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first(),
  insertUser: (env, u) =>
    env.DB.prepare('INSERT INTO users (id, slug, muse_address, muse_code_hash, muse_verified, token_hash, ntfy_topic, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(u.id, u.slug, u.muse_address, u.muse_code_hash ?? null, u.muse_verified ? 1 : 0, u.token_hash, u.ntfy_topic ?? null, Date.now()).run(),
  // Counts the guess before it is checked, so parallel guesses can't get around the limit. False when none are left.
  useCodeTry: async (env, id, max, since) =>
    !!(await env.DB.prepare('UPDATE users SET muse_code_tries = muse_code_tries + 1 WHERE id = ? AND muse_code_tries < ? AND created_at > ? RETURNING id')
      .bind(id, max, since).first()),
  recentSignups: async (env, muse, since) =>
    (await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE muse_address = ? AND created_at > ?').bind(muse, since).first()).n,
  verifyMuse: (env, id) => env.DB.prepare('UPDATE users SET muse_verified = 1, muse_code_hash = NULL WHERE id = ?').bind(id).run(),
  setGmailConfirm: (env, id, encryptedLink) =>
    env.DB.prepare('UPDATE users SET gmail_confirm = ?, gmail_confirm_at = ? WHERE id = ?').bind(encryptedLink, encryptedLink ? Date.now() : null, id).run(),
  setGmail: (env, id, address, token) =>
    env.DB.prepare('UPDATE users SET gmail_address = ?, gmail_token = ? WHERE id = ?').bind(address, token, id).run(),

  alerts: async (env, userId, enabledOnly = false) =>
    (await env.DB.prepare(`SELECT * FROM alerts WHERE user_id = ?${enabledOnly ? ' AND enabled = 1' : ''} ORDER BY created_at`)
      .bind(userId).all()).results.map(parse),
  alert: async (env, userId, id) => parse(await env.DB.prepare('SELECT * FROM alerts WHERE user_id = ? AND id = ?').bind(userId, id).first()),
  countAlerts: async (env, userId) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id = ?').bind(userId).first()).n,
  insertAlert: (env, a) =>
    env.DB.prepare(`INSERT INTO alerts (id, user_id, name, request, domains, keywords, gmail_query, gmail_filter_id,
        condition, action, subscription, status, fail_open, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .bind(a.id, a.user_id, a.name, a.request, JSON.stringify(a.domains), JSON.stringify(a.keywords), a.gmail_query,
        a.gmail_filter_id ?? null, a.condition, a.action, a.subscription ? JSON.stringify(a.subscription) : null,
        a.status, a.fail_open ? 1 : 0, Date.now()).run(),
  deleteAlert: (env, userId, id) => env.DB.prepare('DELETE FROM alerts WHERE user_id = ? AND id = ?').bind(userId, id).run(),
  markSenderSeen: (env, ids) =>
    ids.length && env.DB.prepare(`UPDATE alerts SET status = 'sender_seen' WHERE status = 'waiting_for_sender' AND id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).run(),

  logEvent: (env, e) =>
    env.DB.prepare('INSERT OR IGNORE INTO events (alert_id, at, outcome, check_ms, total_ms, ref, received_at, msg_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(e.alert_id, Date.now(), e.outcome, e.check_ms ?? null, e.total_ms ?? null, e.ref ?? null, e.received_at ?? null, e.msg_key ?? null).run(),
  eventByKey: (env, alertId, key) => env.DB.prepare('SELECT * FROM events WHERE alert_id = ? AND msg_key = ?').bind(alertId, key).first(),
  setEventTotal: (env, ref, ms) => env.DB.prepare('UPDATE events SET total_ms = ? WHERE ref = ?').bind(ms, ref).run(),
  // Only the first report counts, and only for the user's own alerts.
  markDone: (env, userId, ref) =>
    env.DB.prepare('UPDATE events SET done_at = ? WHERE ref = ? AND done_at IS NULL AND alert_id IN (SELECT id FROM alerts WHERE user_id = ?)')
      .bind(Date.now(), ref, userId).run(),
  eventByRef: (env, userId, ref) =>
    env.DB.prepare('SELECT e.*, a.name FROM events e JOIN alerts a ON a.id = e.alert_id WHERE e.ref = ? AND a.user_id = ?').bind(ref, userId).first(),
  stats: async (env, alertId) =>
    env.DB.prepare(`SELECT COUNT(*) AS emails, SUM(outcome != 'no_match') AS alerts, MAX(at) AS last_at,
        CAST(AVG(CASE WHEN outcome != 'no_match' THEN total_ms END) AS INTEGER) AS avg_alert_ms,
        CAST(AVG(done_at - received_at) AS INTEGER) AS avg_done_ms FROM events WHERE alert_id = ?`)
      .bind(alertId).first(),
};
