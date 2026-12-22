# WakeOnMail

Tell your Muse assistant what email to watch for and what to do, in plain English. WakeOnMail wakes it
when that email arrives, instead of having it check on a schedule.

> "When Stussy emails that the Bone Thermal is back in medium, message me the link."

## How it works

```
You -> Muse -> connector (/mcp) -> alert saved, Gmail filter created

Store email -> Gmail filter -> u-<id>@your-domain -> Worker -> AI check -> Muse does the saved action
```

1. **Setup:** an AI model turns the request into an alert: the sender, a yes/no condition and an action. The
   sender's domain is checked against its real website. You approve a preview before anything is saved.
2. **Filter:** a Gmail filter forwards only mail from that sender.
3. **Check:** for each forwarded email, a small AI model answers whether it meets the condition.
4. **Act:** on a match, Muse gets an email with your saved action. It then reports back through `alert_done`,
   which records how long it took.

## Safety

- Text from an incoming email never reaches Muse. Muse gets only your saved action, a link on the sender's own
  domain, the arrival time and a reference id.
- Email content is not stored. Events keep the result, timings and a hash used to skip repeat deliveries.
- Gmail access covers settings and filters, not reading mail. Its token is stored encrypted.
- If the AI check fails, the alert is still sent, marked as not verified.

## Run your own

You need Node 22.5 or later, a domain on Cloudflare, and a Google Cloud project.

1. **Install:** `npm install`, then `npx wrangler login`.
2. **Database:** `npx wrangler d1 create wakeonmail`, put its id in `wrangler.toml`, then
   `npx wrangler d1 migrations apply wakeonmail --remote`.
3. **Settings:** set `MAIL_DOMAIN` and `PUBLIC_URL` in `wrangler.toml`.
4. **Google:** enable the Gmail API and create a web OAuth client with the redirect
   `<PUBLIC_URL>/gmail/callback` and the scope `gmail.settings.basic`. Add your Gmail account as a test user.
5. **Deploy:** `npx wrangler deploy`.
6. **Secrets:** run `npx wrangler secret put <NAME>` for each:
   - `TOKEN_KEY`: a long random string
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   - `SIGNUP_CODE`: optional; makes sign-up invite-only
7. **Email:** turn on Email Routing for the domain and send its catch-all address to the Worker. On the free
   Workers plan, also add and verify each Muse address as a destination.

Then each user opens `PUBLIC_URL`, signs up with their Muse address, adds the connector in Muse, connects Gmail and
confirms forwarding. **Check setup status** on `/connect` shows what is left.

## Development

- `npm test` runs the tests. They need no accounts.
- `npm run eval` measures the AI against sample emails, using real Workers AI models. It needs
  `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. `npm run eval -- --fake` only checks the script.
- `demo/index.html` is a standalone page comparing this with checking on a schedule.

## Known limits

- **Google:** while the OAuth app is in testing mode, only named test users (up to 100) can connect, and access
  expires after 7 days. A public launch needs Google's review.
- **Cloudflare:** the free Workers plan sends only to verified addresses.
- **Lost tokens:** a WakeOnMail token is shown once and can't be replaced yet.
- **Forwarding:** each user has to confirm Gmail forwarding with one click.
