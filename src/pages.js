// Plain HTML pages for sign-in and setup. All dynamic values are escaped.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const page = (title, body, status = 200) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:17px/1.55 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#1a0f1f}
h1{font-size:34px;line-height:1.1}h2{font-size:21px;margin:0 0 4px}input,button{font:inherit;min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid #8f7aa8}
input{width:100%;box-sizing:border-box}button{background:#1a0f1f;color:#fff;cursor:pointer}button.quiet{background:none;color:#1a0f1f}label{display:block;margin:16px 0 4px}
form{margin:12px 0}code{display:inline-block;background:#f3eef6;padding:2px 6px;border-radius:4px;overflow-wrap:anywhere}.copy{display:flex;gap:8px;align-items:center;margin:8px 0}.copy code{flex:1;padding:10px}
.step{border-top:1px solid #ddd3e6;padding:16px 0}.step summary{cursor:pointer}.step h2{display:inline;margin:0}.done h2::after{content:" ✓";color:#1c7a3f}.err{color:#b00020}.small{font-size:15px;color:#5c4d66}</style>
</head><body>${body}
<script>addEventListener('click',async(e)=>{const b=e.target.closest('[data-copy]');if(!b)return;await navigator.clipboard.writeText(b.dataset.copy);b.textContent='Copied'})</script>
</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } });

const copy = (text) => `<div class="copy"><code>${esc(text)}</code><button type="button" class="quiet" data-copy="${esc(text)}">Copy</button></div>`;

const EXAMPLE = 'When the shop emails that the black hoodie is back in medium, message me the link.';

export const signinPage = (env, error) => page('WakeOnMail', `
<h1>Your assistant acts the moment the email arrives</h1>
<p>Tell your Muse what to watch for:</p>
<p>"${EXAMPLE}"</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/signup">
<label for="muse">Your Muse Mail address</label><input id="muse" name="muse" type="email" required placeholder="name@muse.ai">
${env.SIGNUP_CODE ? '<label for="code">Invite code (new accounts only)</label><input id="code" name="code">' : ''}
<p><button>Continue</button></p></form>
<p class="small">New or returning, start here. We send your Muse a code to check it's yours.</p>`);

export const verifyPage = (id, error) => page('Check your Muse', `
<h1>Check your Muse</h1>
<p>We sent a 6-digit code to your Muse Mail address. Ask Muse for it, then enter it here.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/verify"><input type="hidden" name="id" value="${esc(id)}">
<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required>
<p><button>Continue</button></p></form>`);

export const tokenPage = (token, mcpUrl) => page('Connect Muse', `
<h1>Connect Muse</h1>
<p>In Muse, add a custom connector with these two values.</p>
<p><strong>Address</strong></p>${copy(mcpUrl)}
<p><strong>Token</strong> (choose API key or bearer token if Muse asks)</p>${copy(token)}
<p class="small">The token works like a password, and is shown only now. If you lose it, you can make a new one.</p>
<p>Then ask Muse: "List my WakeOnMail alerts." That tells us it's connected.</p>
<p><a href="/setup"><button type="button">I've added it</button></a></p>`);

const button = (action, label, quiet) => `<form method="post" action="${action}"><button${quiet ? ' class="quiet"' : ''}>${label}</button></form>`;

// The email step: connect Gmail, then forwarding, then confirm it.
function gmailStep({ user, forward, forwarding, confirmLink }) {
  const gmail = esc(user.gmail_address);
  if (!user.gmail_address) {
    return `<p>This lets WakeOnMail see the emails your alerts watch for. It manages your Gmail filters, but it can't read your inbox.</p>
<p>On Google's screen, <strong>tick the box</strong> for the Gmail settings permission.</p>${button('/gmail/connect', 'Connect Gmail')}`;
  }
  if (forwarding === 'accepted') return `<p>${gmail} is connected, and forwarding is confirmed.</p>${button('/gmail/connect', 'Reconnect Gmail', true)}`;
  if (forwarding === 'unknown') return `<p class="err">Couldn't check ${gmail} just now. Your access may have expired.</p>${button('/gmail/connect', 'Reconnect Gmail')}`;
  if (confirmLink) {
    return `<p>Gmail sent its confirmation. Open it while signed in to ${gmail}, then press Confirm on Google's page.</p>
<p><a href="${esc(confirmLink)}" target="_blank" rel="noreferrer"><button type="button">Confirm forwarding</button></a></p>`;
  }
  return `<p>${gmail} is connected. Now let Gmail forward to WakeOnMail:</p>${copy(forward)}
<ol><li>Open <a href="https://mail.google.com/mail/u/?authuser=${encodeURIComponent(user.gmail_address)}#settings/fwdandpop" target="_blank" rel="noreferrer">Gmail's forwarding settings</a> on a computer.</li>
<li>Choose <strong>Add a forwarding address</strong> and paste the address above.</li>
<li>Come back here. A <strong>Confirm forwarding</strong> button appears when Gmail's email arrives.</li></ol>`;
}

export const setupPage = (env, data) => {
  const { user, forwarding, alerts, state, notice } = data;
  const from = `alerts@${env.MAIL_DOMAIN}`;
  const rule = `When an email titled "Email received" arrives from ${from}, carry out the WakeOnMail alert it describes right away.`;
  const practiced = !!user.practice_done_at;
  const emailReady = forwarding === 'accepted';
  const seconds = Math.round((user.practice_done_at - user.practice_sent_at) / 1000);
  const trust = `<p>In Muse Mail settings, add this trusted sender:</p>${copy(from)}<p>Then send Muse this message:</p>${copy(rule)}`;

  const steps = [
    { title: 'Connect Muse', done: !!user.mcp_seen_at, body: user.mcp_seen_at
      ? `<p>Muse is connected.</p><p class="small">Lost your token? Making a new one disconnects Muse until you update it there.</p>${button('/token', 'Make a new token', true)}`
      : `<p>Give Muse the WakeOnMail tools, so you can create alerts by asking.</p>${button('/token', 'Show my connector details')}` },
    { title: 'Let Muse act on alerts', done: practiced, body: practiced
      ? `<p>It worked. Muse finished the practice alert ${seconds} second${seconds === 1 ? '' : 's'} after it was sent.</p>${button('/practice', 'Send another', true)}${trust}`
      : `${trust}<p>${user.practice_sent_at ? '<strong>Practice alert sent.</strong> Muse usually acts within a minute or so, and this page updates when it does.' : 'Now try it. Muse should message you "WakeOnMail is working".'}</p>${button('/practice', user.practice_sent_at ? 'Send again' : 'Send practice alert')}` },
    { title: 'Connect Gmail', done: emailReady, body: gmailStep(data) },
    { title: 'Create your first alert', done: alerts > 0, body: `<p>Just ask Muse, in your own words. Name the shop or sender, what to look for, and what to do. For example:</p><p>"${EXAMPLE.replace('the shop', '[shop name]')}"</p><p>Muse shows you the alert before saving it.</p>` },
  ];
  const now = steps.findIndex((s) => !s.done);
  const title = now === -1 ? "You're all set" : !practiced ? 'Set up WakeOnMail' : emailReady ? "You're ready" : 'Muse is ready. Next, connect Gmail.';

  return page('WakeOnMail setup', `
<h1>${title}</h1>
${notice ? `<p class="err">${esc(notice)}</p>` : ''}
${steps.map((s, i) => `<details class="step${s.done ? ' done' : ''}"${i === now ? ' id="now" open' : ''}><summary><h2>${i + 1}. ${s.title}</h2></summary>${s.body}</details>`).join('\n')}
<details class="step"><summary class="small">Optional: alerts from services that send webhooks</summary>
<p>Some services, like payment and form tools, can call a web address when something happens. These alerts don't need Gmail. Ask Muse:</p>
${copy('When a payment over $500 comes in, message me to check it. Use a webhook.')}<p>Muse gives you a private address to paste into that service.</p></details>
${button('/signout', 'Sign out', true)}
<script>document.getElementById('now')?.scrollIntoView({block:'nearest'});
const was=${JSON.stringify(state)};const look=async()=>{try{const r=await fetch('/setup/state');if(r.ok&&(await r.json()).state!==was)location.replace('/setup')}catch{}};
setInterval(()=>document.hidden||look(),5000);${forwarding === 'pending' || forwarding === 'missing' ? "let away=false;addEventListener('visibilitychange',()=>{if(document.hidden)away=true;else if(away)location.replace('/setup')});" : ''}</script>`);
};

export const errorPage = (msg, status = 400, again = { href: '/', label: 'Start again' }) =>
  page('WakeOnMail', `<h1>Something's off</h1><p class="err">${esc(msg)}</p><p><a href="${esc(again.href)}">${esc(again.label)}</a></p>`, status);
