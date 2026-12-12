# Interactive demo

One browser window switches between the provider, four storefronts and an admin view. The application processes orders, signed callbacks, delivery, refunds and profit through its usual code and PostgreSQL. The marketplaces, payments, provider and data consumption are local simulations.

## Start locally

Use the Node and Docker versions in the [README](../README.md). Run `npm ci`, copy `.env.example` to `.env` if needed and run `npm run db:up`. Then start the demo.

```sh
npm run showcase
```

Open [the local demo](http://127.0.0.1:3150/studio/) and use the admin password from `.env`. The three views are for one presenter using an admin session. The browser never needs the website API key. For website purchases, the buyer's own order page is available via **Open buyer order page**. Its URL is private.

The command builds the UI and server, creates and migrates a database named after the local database with `_showcase` appended, and seeds the catalogue. The PostgreSQL role needs permission to create that database on first use. The server binds to loopback. Set `SHOWCASE_PORT` to change its port. It starts local provider, Shopee and Lazada servers on free loopback ports, connects the three marketplace accounts and runs price and stock publication before accepting checkouts. The regular `npm start` server has no simulator endpoints.

**Reset** starts a new visible run for all tabs. It clears the simulator queue, the visible history and the list of orders for this run. Restarting the process also starts a new run. Neither operation deletes database records. The full admin can still see old orders, but the in-memory provider cannot look up sales from a previous process. Use a fresh order for each walkthrough.

## Compare the storefronts

Open [Storefront](http://127.0.0.1:3150/studio/#shop) and select a destination. The shop menu at the top right keeps the selected plan and quantity when switching on a product page. For example, compare the duration options for China 1 GB/day at three days in each shop. The same provider product appears in different listings.

| Shop | Experience | Delivery |
| --- | --- | --- |
| Website (WEB) | Five destinations, with day passes and fixed plans together on each destination page | My eSIMs and a private buyer page |
| Shopee MY (SP1 and SP2) | Separate shops with 36 listings each, filters and shop-specific SKUs | My purchases → Shopee chat |
| Lazada MY (LZ1) | 16 listings, destination tabs, delivery details and a seller panel | My purchases → Lazada chat |

Use **Buy Now** or **Add to Cart** and check out multiple variations together. On phones, confirm the variation in the bottom sheet. Each shop has a separate cart, saved items and order history. Carts and preferences live in the current tab until refresh. Orders remain visible across reloads during the same server run. Shop names and storefront designs are illustrative.

Marketplace checkouts send signed order notifications to the real channel handlers. The buyer view simulates chat for delivered cards and removes codes under refund review. In this demo the seller confirms the selected card automatically when a refund covers one of several identical units. **Review refund** in the local demo simulates the marketplace's decision and reads it back through the channel adapter. The full admin follows the normal workflow.

## Suggested walkthrough

1. In **Admin → Listings**, compare China day passes on Shopee, Lazada and the website. Open one variation to inspect the product mapping. The catalogue covers 570 products. Choose **View in store** to open the matching variation in that shop.
2. In **Provider**, apply **Duplicate webhooks** once. The diagram previews this rule. Each incoming purchase consumes one queued rule and any remaining purchases behave normally.
3. In **Storefront**, choose **Website**, open China, select 1 GB/day for three days and increase the quantity to three. Select **Continue to checkout**, then **Simulate payment**. With the sample configuration the total is RM 44.64. The buyer receives three test QR codes.
4. In **Admin → Orders**, expect three create calls, five issuance callbacks, three delivered units and three provider costs. **Replay order** posts the same paid order again. Check those numbers and the original delivery timestamps in **View activity**.
5. Use the **Provider** link on one card, then **Install** and **Start use**. Installation sends a profile event (4). Connecting sends an order-status event (5). The usage slider changes simulated usage. A fixed pack reaches USED at its limit. A daily pack stays in use.
6. In **Storefront → My eSIMs**, request a refund for that card. Its code disappears. Approve RM 8 in **Admin**, and record USD 1 separately after the supplier credit is agreed. At the sample rates, profit falls from RM 13.54 to RM 9.54. The K7 card ends at the provider, while two codes remain available. A non-K7 card in use instead needs manual follow-up when the provider declines termination.

## Other cases

- Open a provider card's details and use **Send webhook**. An exact repeated issuance body is deduplicated by its hash. A fresh timestamp produces a new event for the existing purchase. Compare **View receipts**, cost entries and delivered units. A processed receipt means the handler finished, even when an older event changed nothing.
- For **Missing webhook** or **Timeout, then 4010**, use **Run scheduled step** on the affected card. This advances its next scheduled lookup or retry without a long wait. The client timeout itself still takes about ten seconds.
- A refused purchase may need **Retry purchase**, while a temporary failure can schedule another attempt. A new queue rule can affect the next attempt.
- The interactive command runs the relevant jobs after actions. It does not start the regular background loop. Marketplace profit stays estimated until settlement. For a walkthrough including settlement, use the separate [scripted demo](../README.md#the-demo).

Run `npm test -- test/studio.spec.ts` with a dedicated test database to verify the interactive flow. The test harness clears that test database between cases.
