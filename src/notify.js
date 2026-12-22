export async function push(env, { title, message, url, priority = 5 }, attempts = 3) {
  const headers = { 'content-type': 'application/json' };
  if (env.NTFY_TOKEN) headers.authorization = `Bearer ${env.NTFY_TOKEN}`;
  const body = JSON.stringify({
    topic: env.NTFY_TOPIC,
    title,
    message,
    priority,
    ...(url && { click: url, actions: [{ action: 'view', label: 'Open', url }] }),
  });
  let error;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(env.NTFY_URL || 'https://ntfy.sh', {
        method: 'POST', headers, body, signal: AbortSignal.timeout(5000),
      });
      if (res.ok) return;
      error = new Error(`ntfy returned ${res.status}`);
    } catch (e) {
      error = e;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
  }
  throw error;
}
