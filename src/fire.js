// What happens to anything that arrives, by email or webhook: check it against alerts, skip repeats, wake Muse.
import { db } from './db.js';
import { checkEmail } from './check.js';
import { push } from './notify.js';
import { randomId } from './crypto.js';
import { sendMuse, museText } from './muse.js';

// Mail servers redeliver an email when a delivery is cut off, even if its alert already went out.
// Returns the ref to alert with, or null if another delivery of this email already alerted.
async function claimEvent(env, event) {
  try {
    await db.logEvent(env, event);
    let row = await db.eventByKey(env, event.alert_id, event.msg_key);
    if (!row || row.ref === event.ref) return event.ref;
    // Another delivery has it. Give that one time to finish; if it never does, alert from here:
    // a repeated alert is better than a missed one.
    const until = Date.now() + Number(env.DEDUPE_WAIT_MS ?? 10000);
    while (row.total_ms == null && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1000));
      row = (await db.eventByKey(env, event.alert_id, event.msg_key)) || row;
    }
    return row.total_ms == null ? row.ref : null;
  } catch (e) {
    console.log('EVENT NOT SAVED', String(e).slice(0, 200)); // a database problem must not stop the alert
    return event.ref;
  }
}

// item is what arrived, in parseEmail's shape. linkFor(alert) returns a safe link or nothing.
export async function runAlerts(env, user, alerts, item, { started, msg_key, linkFor }) {
  const checks = await Promise.all(alerts.map(async (a) => ({ a, ...(await checkEmail(env, a, item)) })));
  await Promise.all(checks.map(async ({ a, outcome, ms }) => {
    if (outcome === 'no_match') {
      await db.logEvent(env, { alert_id: a.id, outcome, check_ms: ms, total_ms: Date.now() - started, received_at: started, msg_key });
    } else {
      const link = linkFor(a);
      // Saved before sending, so a repeat delivery is caught and a fast report from Muse finds it.
      const ref = await claimEvent(env, { alert_id: a.id, outcome, check_ms: ms, ref: randomId(9), received_at: started, msg_key });
      if (!ref) {
        console.log('DUPLICATE', a.id, 'already alerted for this');
        return;
      }
      const sends = [sendMuse(env, user, museText(a, link, outcome, started, ref))];
      if (user.ntfy_topic) sends.push(push({ ...env, NTFY_TOPIC: user.ntfy_topic }, { title: a.name, message: outcome === 'unverified' ? 'Possible match (not verified)' : 'Match', url: link }));
      const results = await Promise.allSettled(sends);
      results.forEach((r, i) => r.status === 'rejected' && console.log(i ? 'PHONE FAILED' : 'MUSE FAILED', String(r.reason)));
      if (results[0].status === 'fulfilled') await db.setEventTotal(env, ref, Date.now() - started);
    }
    console.log('ALERT', a.id, outcome, `${ms}ms check`);
  }));
}
