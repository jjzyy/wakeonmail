// Runs the AI checker and compiler against real Workers AI models and prints how often they are right.
//   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... npm run eval     (token needs Workers AI read)
//   npm run eval -- --fake    checks the script itself with a keyword "model", no account needed
// Optional: CHECK_MODEL / COMPILE_MODEL to compare models.
import { readFileSync } from 'node:fs';
import { checkEmail } from '../src/check.js';
import { compileRequest } from '../src/compile.js';

const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const fake = process.argv.includes('--fake');
const { CLOUDFLARE_ACCOUNT_ID: acct, CLOUDFLARE_API_TOKEN: key } = process.env;
if (!fake && !(acct && key)) {
  console.error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or pass --fake.');
  process.exit(1);
}

// Same shape as the Workers AI binding, over Cloudflare's REST API.
const AI = fake
  ? { run: async (_, i) => ({ response: i.messages[1].content.startsWith('Request:')
      ? { name: 'x', senders: [{ brand: 'Stussy', domain: 'stussy.com' }], condition: 'Does this email?', action: 'Message me.', needs_subscription: true }
      : { match: /back|restock/i.test(i.messages[1].content.match(/Subject: (.*)/)[1]), confidence: 1 } }) }
  : { run: async (model, input) => {
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/${model}`, {
        method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(input),
      });
      const j = await r.json();
      if (!j.success) throw new Error(JSON.stringify(j.errors));
      return j.result;
    } };
const env = { AI, CHECK_MODEL: process.env.CHECK_MODEL, COMPILE_MODEL: process.env.COMPILE_MODEL };

let tp = 0, fp = 0, fn = 0, tn = 0, failed = 0;
const times = [];
for (const group of cases.checks) {
  console.log(`\n${group.alert}`);
  for (const c of group.cases) {
    const from = c.from.toLowerCase();
    const r = await checkEmail(env, { condition: group.alert, fail_open: false },
      { from, host: from.split('@').pop(), name: '', subject: c.subject, text: c.body });
    times.push(r.ms);
    const got = r.outcome === 'match';
    if (r.outcome === 'no_match' && r.ms >= 8000) failed++;
    got && c.want ? tp++ : got ? fp++ : c.want ? fn++ : tn++;
    console.log(`  ${got === c.want ? 'ok   ' : 'WRONG'} want ${c.want ? 'yes' : 'no '} got ${got ? 'yes' : 'no '}  ${String(r.ms).padStart(5)}ms  ${c.subject}`);
  }
}
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
times.sort((a, b) => a - b);
console.log(`\nChecker: precision ${pct(tp, tp + fp)} (alerts that were right), recall ${pct(tp, tp + fn)} (matches caught), ` +
  `${tp + tn}/${tp + tn + fp + fn} right, median ${times[times.length >> 1]}ms, slowest ${times.at(-1)}ms${failed ? `, ${failed} timeouts` : ''}`);

console.log('\nCompiler:');
for (const c of cases.compiles) {
  try {
    const a = await compileRequest(env, c.request);
    const ok = c.domains.every((d) => a.domains.includes(d)) && a.needs_subscription === c.needs_subscription;
    console.log(`  ${ok ? 'ok   ' : 'CHECK'} ${c.request}\n        ${a.gmail_query} | ${a.condition} | ${a.action} | subscription ${a.needs_subscription}`);
  } catch (e) {
    console.log(`  ERROR ${c.request}: ${e.message}`);
  }
}
