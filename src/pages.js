// Plain HTML pages for sign-up and Gmail connect. All dynamic values are escaped.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const page = (title, body) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:17px/1.55 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#1a0f1f}
h1{font-size:34px;line-height:1.1}input,button{font:inherit;min-height:44px;padding:8px 12px;border-radius:8px;border:1px solid #8f7aa8}
input{width:100%}button{background:#1a0f1f;color:#fff;cursor:pointer}label{display:block;margin:16px 0 4px}
code{background:#f3eef6;padding:2px 6px;border-radius:4px;overflow-wrap:anywhere}li{margin:10px 0}.err{color:#b00020}</style>
</head><body>${body}</body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' } });

export const signupPage = (env, error) => page('WakeOnMail', `
<h1>Act on email the moment it arrives</h1>
<p>Tell your Muse what email to watch for and what to do. WakeOnMail sets up the Gmail filter and checks each email with AI.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/signup">
<label for="muse">Your Muse Mail address</label><input id="muse" name="muse" type="email" required placeholder="name@muse.ai">
${env.SIGNUP_CODE ? '<label for="code">Invite code</label><input id="code" name="code" required>' : ''}
<p><button>Create my WakeOnMail address</button></p></form>
<p>Already have a WakeOnMail token? <a href="/connect">Connect Gmail</a>.</p>`);

export const verifyPage = (token, error) => page('Check your Muse', `
<h1>Check your Muse</h1>
<p>We sent a 6-digit code to your Muse Mail address. Ask Muse for it, then enter it here.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/verify"><input type="hidden" name="token" value="${esc(token)}">
<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required>
<p><button>Verify</button></p></form>`);

export const welcomePage = (env, { token, forward, mcpUrl }) => page('Your WakeOnMail setup', `
<h1>Almost there</h1>
<p>Save your token now. It is shown only once and works like a password.</p>
<p><code>${esc(token)}</code></p>
<ol>
<li>In Muse, add a custom connector with URL <code>${esc(mcpUrl)}</code> and the token above as its bearer token.</li>
<li>In Muse Mail settings, add <code>alerts@${esc(env.MAIL_DOMAIN)}</code> as a trusted sender, and tell Muse:
"When an email titled Email received arrives from alerts@${esc(env.MAIL_DOMAIN)}, carry out the WakeOnMail alert it describes."</li>
<li>Connect Gmail so filters are created for you:
<form method="post" action="/gmail/connect"><input type="hidden" name="token" value="${esc(token)}"><button>Connect Gmail</button></form></li>
<li>In Gmail settings, Forwarding and POP/IMAP, add <code>${esc(forward)}</code>. Gmail then sends WakeOnMail a confirmation link. After a minute, open the <a href="/connect">connect page</a>, press <strong>Check setup status</strong>, and use the <strong>Confirm forwarding</strong> button.</li>
</ol>
<p>Then ask Muse something like: "When the shop emails that the black hoodie is back in medium, message me the link."</p>`);

export const connectPage = () => page('Connect Gmail', `
<h1>Connect Gmail</h1>
<p>Lets WakeOnMail create and delete the Gmail filters for your alerts. It can't read your email.</p>
<p>On Google's screen, tick the box next to the Gmail settings permission (it is not ticked for you), then press Continue.</p>
<form method="post" action="/gmail/connect"><label for="token">Your WakeOnMail token</label>
<input id="token" name="token" type="password" autocomplete="off" required><p><button>Connect Gmail</button>
<button formaction="/status">Check setup status</button></p></form>`);

export const statusPage = ({ gmail, forward, forwarding, confirmLink, confirmAt }) => {
  const step = forwarding === 'accepted'
    ? '<p><strong>Forwarding is confirmed.</strong> New alerts create their Gmail filters automatically.</p>'
    : confirmLink
      ? `<p>Gmail sent a confirmation${confirmAt ? ` at ${esc(new Date(confirmAt).toUTCString())}` : ''}. Open it while signed in to ${esc(gmail || 'your Gmail')}, then press Confirm on Google's page:</p>
<p><a href="${esc(confirmLink)}" rel="noreferrer"><button type="button">Confirm forwarding</button></a></p>
<p>Then come back and check status again.</p>`
      : `<p>No confirmation from Gmail has arrived yet. In Gmail, go to Settings, Forwarding and POP/IMAP, and add <code>${esc(forward)}</code> as a forwarding address (or resend its confirmation), then check status again.</p>`;
  return page('WakeOnMail setup', `<h1>Setup status</h1>
<ul><li>Gmail: ${gmail ? esc(gmail) + ' connected' : 'not connected. <a href="/connect">Connect Gmail</a>'}</li>
<li>Forwarding to <code>${esc(forward)}</code>: ${esc(forwarding)}</li></ul>${step}`);
};

export const connectedPage = (forward, address) => page('Gmail connected', `
<h1>Gmail connected</h1><p>${esc(address)} is connected. If you haven't yet, add <code>${esc(forward)}</code>
as a forwarding address in Gmail settings. After a minute, open the <a href="/connect">connect page</a> and press <strong>Check setup status</strong> to confirm it.</p>`);

export const errorPage = (msg, status = 400, again = { href: '/', label: 'Start again' }) => {
  const r = page('WakeOnMail', `<h1>Something's off</h1><p class="err">${esc(msg)}</p><p><a href="${esc(again.href)}">${esc(again.label)}</a></p>`);
  return new Response(r.body, { status, headers: r.headers });
};
