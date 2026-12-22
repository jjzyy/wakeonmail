const SKIP = /unsubscribe|preferences|privacy|view (this )?(email )?in (your )?browser|instagram|facebook|twitter|tiktok/i;

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&#x3D;/gi, '=').replace(/&#61;/g, '=');

export function extractLinks({ html = '', text = '' }) {
  const links = [];
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const alt = [...m[3].matchAll(/\balt\s*=\s*(["'])(.*?)\1/gi)].map((a) => a[2]).join(' ');
    const label = `${m[3].replace(/<[^>]+>/g, ' ')} ${alt}`.replace(/\s+/g, ' ').trim();
    links.push({ url: decode(m[2].trim()), label });
  }
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) links.push({ url: m[0], label: '' });
  return links.filter((l) => /^https?:\/\//i.test(l.url) && !SKIP.test(`${l.label} ${l.url}`));
}
