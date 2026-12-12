# Interactive demo

One browser window switches between the mock provider, a website checkout and an admin view. The application handles the website orders, signed callbacks, delivery, refunds and profit through its usual code and PostgreSQL. The payments, provider and data consumption are simulated.

## Start locally

Use the Node and Docker versions in the [README](../README.md). Run `npm ci`, copy `.env.example` to `.env` if needed and run `npm run db:up`. Then start the demo.

```sh
npm run showcase
```

Open [the local demo](http://127.0.0.1:3150/studio/) and use the admin password from `.env`. The three views are for one presenter using an admin session. The browser never needs the website API key. The buyer's own order page is available via **Open buyer order page**. Its URL is private.

The command builds the UI and server, creates and migrates a database named after the local database with `_showcase` appended, and seeds the catalogue. The PostgreSQL role needs permission to create that database on first use. The server binds to loopback. Set `SHOWCASE_PORT` to change its port. It starts its own mock provider on a free local port. The regular `npm start` server has no simulator endpoints.

**Reset** starts a new visible run for all tabs. It clears the simulator queue, the visible history and the list of orders for this run. Restarting the process also starts a new run. Neither operation deletes database records. The full admin can still see old orders, but the in-memory provider cannot look up sales from a previous process. Use a fresh order for each walkthrough.

## Suggested walkthrough

1. In **Admin → Listings**, compare China day passes on Shopee, Lazada and the website. Open one variation to inspect the product mapping. The catalogue covers 570 products. The view uses SP1 as the example Shopee shop and shows target marketplace prices and published website prices.
2. In **Provider**, apply **Duplicate webhooks** once. The diagram previews this rule. Each incoming purchase consumes one queued rule and any remaining purchases behave normally.
3. In **Storefront**, keep the default China 1 GB/day for three days, quantity three. Select **Simulate payment**. With the sample configuration the total is RM 44.64. The buyer receives three test QR codes.
4. In **Admin → Orders**, expect three create calls, five issuance callbacks, three delivered units and three provider costs. **Replay order** posts the same paid order again. Check those numbers and the original delivery timestamps in **View activity**.
5. Use the **Provider** link on one card, then **Install** and **Start use**. Installation sends a profile event (4). Connecting sends an order-status event (5). The usage slider changes simulated usage. A fixed pack reaches USED at its limit. A daily pack stays in use.
6. In **Storefront → My eSIMs**, request a refund for that card. Its code disappears. Approve RM 8 in **Admin**, and record USD 1 separately after the supplier credit is agreed. At the sample rates, profit falls from RM 13.54 to RM 9.54. The K7 card ends at the provider, while two codes remain available. A non-K7 card in use instead needs manual follow-up when the provider declines termination.

## Other cases

- Open a provider card's details and use **Send webhook**. An exact repeated issuance body is deduplicated by its hash. A fresh timestamp produces a new event for the existing purchase. Compare **View receipts**, cost entries and delivered units. A processed receipt means the handler finished, even when an older event changed nothing.
- For **Missing webhook** or **Timeout, then 4010**, use **Run scheduled step** on the affected card. This advances its next scheduled lookup or retry without a long wait. The client timeout itself still takes about ten seconds.
- A refused purchase may need **Retry purchase**, while a temporary failure can schedule another attempt. A new queue rule can affect the next attempt.
- The interactive command runs the relevant jobs after actions. It does not start the regular background loop or the marketplace servers. For all three channels and settlement, use the separate [scripted demo](../README.md#the-demo).

Run `npm test -- test/studio.spec.ts` with a dedicated test database to verify the interactive flow. The test harness clears that test database between cases.
