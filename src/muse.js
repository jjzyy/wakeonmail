// Waking Muse. It has no public webhook of its own, so the way in is an email from a sender it trusts.
export const alertsFrom = (env) => `alerts@${env.MAIL_DOMAIN}`;

export const sendMuse = (env, user, text, subject = 'Email received') =>
  env.EMAIL.send({ from: alertsFrom(env), to: user.muse_address, subject, text });

// Only user-authored text (alert name and action) and a validated link reach Muse. Never the sender's text.
export const museText = (alert, link, outcome, receivedAt, ref) => {
  const thing = alert.source === 'webhook' ? 'event' : 'email';
  return `WakeOnMail alert "${alert.name}": ${alert.action}` +
    (outcome === 'unverified' ? `\n(The AI check failed, so this ${thing} was not verified as a match.)` : '') +
    (link ? `\nLink: ${link}` : '') +
    `\n${thing === 'event' ? 'Event' : 'Email'} arrived: ${new Date(receivedAt).toISOString().slice(0, 19).replace('T', ' ')} UTC` +
    `\nRight after doing this, call the WakeOnMail tool alert_done with ref "${ref}". Then tell the user when the ${thing} arrived, in their time zone, and how long after that you acted.`;
};
