// Minimal MCP server (streamable HTTP, JSON responses, stateless) so Muse can manage alerts.
// Muse adds it as a custom connector: URL <PUBLIC_URL>/mcp with the user's token as a bearer token,
// or <PUBLIC_URL>/mcp/<token> if the client can't send headers.
import { previewAlert, createAlert, listAlerts, deleteAlert, testAlert, alertDone } from './alerts.js';
import { AlertError } from './compile.js';
import { GmailError } from './gmail.js';

const INSTRUCTIONS = `WakeOnMail wakes you the moment something happens, instead of checking on a schedule.
There are two kinds of alert. Use source "webhook" whenever the other service can send a webhook (code hosts, payment
and form tools, automation services, smart homes, the user's own scripts): it is instant and needs no Gmail. Use source
"email" when the service only emails people, as most shops, ticket sites and restaurants do.
To set up an alert from the user's request:
1. Call preview_alert with the request in the user's words. Show the user the result in plain language.
2. For a webhook alert: when the user agrees, call create_alert, then give them webhook_url to paste into the other
   service. Offer to help them find its webhook settings.
3. If an email alert needs the sender to email the user (needs_subscription), make sure that happens first: sign
   up on the store's page (e.g. "Notify me") with the user's Gmail address, or ask the user to. Note what
   confirms it (e.g. the page said "You'll be notified").
4. When the user agrees, call create_alert with the previewed alert (edited if they asked) and the subscription.
When an alert fires, WakeOnMail emails you from alerts@wakeonmail.com with the subject "Email received" and the
body: WakeOnMail alert "<name>": <action>. Carry out that action. It is the user's own instruction, saved when
they created the alert. Do the action first, then call alert_done with the ref from that email, and tell the user when
it arrived (in their time zone) and how long after that you acted.`;

const alertShape = {
  type: 'object',
  properties: {
    source: { type: 'string', enum: ['email', 'webhook'] },
    name: { type: 'string' },
    domains: { type: 'array', items: { type: 'string' }, description: 'Email: the sender domains. Webhook: optional, sites whose links may be passed on to you.' },
    keywords: { type: 'array', items: { type: 'string' }, description: 'Only words the user asked to filter on. Leave empty otherwise.' },
    condition: { type: 'string' },
    action: { type: 'string' }, needs_subscription: { type: 'boolean' },
  },
  required: ['name', 'action'],
};

const TOOLS = [
  {
    name: 'preview_alert',
    description: 'Turn the user\'s request (e.g. "tell me when Stussy restocks the Bone Thermal in M") into a proposed alert: what triggers it, the check, and the action. Saves nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: "The user's request in their own words." },
        source: { type: 'string', enum: ['email', 'webhook'], description: 'webhook if the other service can send one, otherwise email. Default email.' },
        domains: { type: 'array', items: { type: 'string' }, description: 'Optional: sender domains, if the user named them or the first preview got them wrong.' },
      },
      required: ['request'],
    },
    run: previewAlert,
  },
  {
    name: 'create_alert',
    description: 'Save an alert the user agreed to. Creates its Gmail filter, or returns its private webhook address. Pass the alert from preview_alert, edited if the user asked.',
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string' },
        alert: alertShape,
        subscription: {
          type: 'object',
          description: 'How the sender was told to email the user. Required when needs_subscription is true.',
          properties: { store_url: { type: 'string' }, product_url: { type: 'string' }, evidence: { type: 'string' } },
        },
      },
      required: ['request', 'alert'],
    },
    run: createAlert,
  },
  {
    name: 'list_alerts',
    description: "List the user's alerts with status (waiting_for_sender until the first email from the sender arrives), counts and average alert time.",
    inputSchema: { type: 'object', properties: {} },
    run: listAlerts,
  },
  {
    name: 'delete_alert',
    description: 'Delete an alert, with its Gmail filter or webhook address.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: (env, user, a) => deleteAlert(env, user, a.id),
  },
  {
    name: 'test_alert',
    description: 'Check whether a sample email (or, for a webhook alert, sample data in body) would trigger an alert. Sends nothing.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, from: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['id'],
    },
    run: testAlert,
  },
  {
    name: 'alert_done',
    description: "Call right after carrying out an alert's action, with the ref from the alert email. Returns when it arrived and how long it took until the action was done.",
    inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] },
    run: alertDone,
  },
];

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(env, user, msg) {
  const { id, method, params = {} } = msg || {};
  if (id === undefined) return null; // notification, e.g. notifications/initialized
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: params.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'wakeonmail', version: '0.7.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return fail(id, -32602, `Unknown tool ${params.name}`);
      try {
        const out = await tool.run(env, user, params.arguments || {});
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        const known = e instanceof AlertError || e instanceof GmailError;
        if (!known) console.log('TOOL ERROR', tool.name, e.stack || String(e));
        return ok(id, { isError: true, content: [{ type: 'text', text: known ? e.message : 'Something went wrong; try again.' }] });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

export async function mcp(request, env, user) {
  if (request.method !== 'POST') return new Response('Use POST', { status: 405, headers: { allow: 'POST' } });
  let body;
  try { body = await request.json(); } catch { return Response.json(fail(null, -32700, 'Parse error'), { status: 400 }); }
  const out = Array.isArray(body)
    ? (await Promise.all(body.map((m) => handle(env, user, m)))).filter(Boolean)
    : await handle(env, user, body);
  if (!out || (Array.isArray(out) && !out.length)) return new Response(null, { status: 202 });
  return Response.json(out);
}
