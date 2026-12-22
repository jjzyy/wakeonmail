# WakeOnMail

**The best things in your inbox go to whoever acts first. WakeOnMail makes that you.**

Tell your Muse assistant what email to watch for and what to do about it, in plain English:

> "When the shop emails that the black hoodie is back in medium, message me the link."

The moment that email arrives, Muse acts. That takes **around a minute, and as quick as 20 seconds**.

## Why not check on a schedule?

**Because by the time a schedule looks, it's gone.**

Picture an assistant that checks your inbox every hour. It checks at 9:59. At 10:00, the email you've waited weeks for
lands: *back in stock*. Your size sells out at 10:06. At 10:59, your assistant proudly tells you the good news.

It did its job perfectly, and you still lost.

### Time: the one thing you can't get back

| | Average wait | Worst case |
|---|---|---|
| **WakeOnMail** | **Around a minute** | Doesn't depend on a schedule |
| Check every 15 minutes | 7.5 minutes | 15 minutes |
| Check every hour | 30 minutes | 1 hour |
| Check every 6 hours | 3 hours | 6 hours |

An hourly check leaves you waiting about **30 times longer** on average. And those are only the waits before the check
starts; the assistant still has to read the inbox and act.

### Noise: hear from it only when it matters

Scheduled assistants like to report in: *nothing new, nothing new, still nothing.* Soon you stop reading, right before
the message that counts. WakeOnMail stays silent until an email truly matches, so when it speaks, you look.

### Tokens and cost: stop paying to find nothing

Every scheduled check wakes the AI, loads its instructions and searches your inbox, even when nothing is there. You pay
for every look, and most looks find nothing. Checking more often to catch things sooner only makes it worse: the closer a
schedule gets to instant, the more it spends on an empty inbox.

WakeOnMail uses no AI while it waits. A small AI check runs when an email passes your filter, and Muse wakes only on a
match.

### Where seconds decide it

**First come, first served**
- **Restocks and limited drops:** sneakers, streetwear, collectibles, small-batch products
- **Tickets:** presale codes, "your spot is open" emails, returned tickets
- **Restaurant cancellations:** a table opening up at a place that's always full
- **Campsites and permits:** cancellations at popular parks and hikes
- **Appointments:** passport and visa slots, in-demand doctors, full classes
- **Mistake fares and flash deals:** often gone within the hour
- **Rental listings:** in tight markets, the first few replies win
- **Marketplace searches:** the item you've been hunting for, just listed

## How it works

```mermaid
flowchart LR
  W[Another service sends a webhook] --> C[Cloudflare Worker]
  A[Email arrives in Gmail] --> B[Gmail filter forwards it]
  B --> C
  C --> D{AI check: does it<br/>meet the condition?}
  D -- No --> E[Nothing happens]
  D -- Yes --> F[Muse does your saved action]
```

There are two kinds of alert:

- **Webhook alerts** are for services that can call a web address when something happens, such as code hosts, payment and
  form tools, and smart homes. Muse gives you a private address to paste into the service. No Gmail needed.
- **Email alerts** are for everything that only sends email, like most shops, ticket sites and restaurants.

Muse talks to WakeOnMail through a connector, so you manage everything by chatting. Ask Muse to create, list, test or
delete an alert, and it does the rest. After acting on an alert, Muse reports back so you can see how long it took.

When you ask for an email alert, an AI model turns your words into four parts, and Muse shows them to you before saving:

| Part | Example |
|---|---|
| Sender | `yourfavoriteshop.com`, checked against the shop's real website |
| Gmail filter | `from:(yourfavoriteshop.com)` |
| Condition | "Does this email announce that the black hoodie is back in stock in medium?" |
| Action | "Message me the link." |

The condition is what lets a restock email through and keeps a sale email from the same shop quiet.

Webhook alerts have only the condition and the action. Leave out the condition and every event alerts.

Email alerts can only react to emails that get sent, so sign up for the shop's restock notification first.

## Privacy and safety

- **Emails and webhooks can't give Muse instructions.** An alert contains only your saved name and action, a link on a
  site the alert names, the arrival time and a reference id. It never includes the text that arrived.
- **Webhook addresses are private.** Each is long and random, limited to a set number of events an hour, and stops
  working when you delete the alert. Anyone who has the address can trigger that alert, so don't share it.
- **What arrives isn't stored.** The database keeps each result, its timing and a hash used to skip repeat deliveries.
  The text is sent to Cloudflare Workers AI for the check.
- **Gmail access is limited** to settings and filters. WakeOnMail can't read your inbox; it sees only what your
  filters forward. The Gmail token is stored encrypted.
- **Missed alerts are treated as worse than extra ones.** If the AI check fails, the alert is still sent and
  marked as not verified.
- **Muse addresses are verified** with a code that expires and allows only a few guesses.
