// Plays stage.html in a separate headless Chrome and saves each frame with its time. Usage: node record.mjs <out dir>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
const out = process.argv[2];
rmSync(out + '/frames', { recursive: true, force: true });
mkdirSync(out + '/frames', { recursive: true });
const server = spawn('node', [new URL('server.mjs', import.meta.url).pathname.replaceAll('%20', ' ')], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(Error('server stopped'))); });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${out}/profile`, '--window-size=1920,1080', '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let code = 0;
try {
  let tab;
  for (let i = 0; i < 60 && !tab; i++) { await new Promise((r) => setTimeout(r, 250)); tab = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const waiting = new Map(); const frames = [];
  const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { waiting.get(m.id)(m); return; }
    if (m.method === 'Page.screencastFrame') {
      const name = `${out}/frames/${String(frames.length).padStart(5, '0')}.jpg`;
      writeFileSync(name, Buffer.from(m.params.data, 'base64'));
      frames.push(`${m.params.metadata.timestamp}\t${name}`);
      cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId });
    }
  };
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: 'http://localhost:8799/_stage' });
  await new Promise((r) => setTimeout(r, 1500));
  await cdp('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080 });
  const r = await cdp('Runtime.evaluate', { expression: 'run()', awaitPromise: true, returnByValue: true });
  await cdp('Page.stopScreencast');
  writeFileSync(out + '/frames.tsv', frames.join('\n'));
  const err = r.result.exceptionDetails;
  console.log(frames.length, 'frames', err ? 'FAILED ' + (err.exception?.description || err.text) : r.result.result.value);
  code = err ? 1 : 0;
} finally { chrome.kill(); server.kill(); }
process.exit(code);
