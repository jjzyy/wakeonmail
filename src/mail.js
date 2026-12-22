import PostalMime from 'postal-mime';
import { extractLinks } from './links.js';

// host is domain or a subdomain of it (mailer.stussy.com matches stussy.com).
export const onDomain = (host, domain) => {
  host = (host || '').toLowerCase();
  return host === domain || host.endsWith('.' + domain);
};

export async function parseEmail(raw) {
  const m = await PostalMime.parse(raw);
  // Use the From header: Gmail forwarding rewrites the envelope sender.
  const from = (m.from?.address || '').toLowerCase();
  return {
    from,
    host: from.split('@').pop(),
    name: m.from?.name || '',
    subject: m.subject || '',
    messageId: m.messageId || '',
    date: m.date || '',
    text: m.text || (m.html || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' '),
    html: m.html || '',
  };
}

// A product page on one of the alert's domains, without query text; otherwise that domain's home page.
// Never a link the sender chose to another site.
export function storeLink(email, domains) {
  for (const { url } of extractLinks(email)) {
    try {
      const u = new URL(url);
      const d = domains.find((x) => onDomain(u.hostname, x));
      const path = u.pathname.match(/\/products\/[\w-]{1,100}/)?.[0];
      if (d && path && u.protocol === 'https:') return `https://${u.hostname.toLowerCase()}${path}`;
    } catch {}
  }
  const d = domains.find((x) => onDomain(email.host, x)) || domains[0];
  return d ? `https://${d}` : undefined;
}
