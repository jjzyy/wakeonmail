import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLinks } from '../src/links.js';
import { push } from '../src/notify.js';

test('extractLinks: decodes links and skips unsubscribe and social links', () => {
  const html = '<a href="https://www.stussy.com/account/unsubscribe">Unsubscribe</a><a href="https://instagram.com/stussy">IG</a><a href="https://www.stussy.com/products/bone-thermal?variant=1&amp;a=2"><img alt="Shop"></a>';
  assert.deepEqual(extractLinks({ html }), [{ url: 'https://www.stussy.com/products/bone-thermal?variant=1&a=2', label: 'Shop' }]);
});

test('push: sends the topic and link, and retries once after a failure', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: sent.length > 1, status: 429 }; };
  await push({ NTFY_TOPIC: 't' }, { title: 'A', message: 'B', url: 'https://x.com' });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].topic, 't');
  assert.equal(sent[1].click, 'https://x.com');
});

test('push: throws when every attempt fails', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 429 });
  await assert.rejects(push({ NTFY_TOPIC: 't' }, { title: 'A', message: 'B' }, 1), /429/);
});
