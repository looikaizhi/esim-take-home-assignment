# eSIM product and order system

Sells one provider's **570 eSIMs** on our website, **Shopee MY** and **Lazada MY**. It groups them into listings for each shop, prices and publishes them, buys an eSIM from the provider for every unit paid for, delivers it, and follows refunds and profit. The design is in [docs/design.md](docs/design.md).

[![One order to the ledger · Video demo, 2½ minutes, no sound](docs/assets/demo-cover.svg)](video/demo.mp4)

**[video/demo.mp4](video/demo.mp4)** (2½ minutes, no sound) follows one website order of 3 eSIMs to the ledger: how the listings are grouped, the order, duplicate webhooks and a replayed order, a refund of 1 card of 3, the profit and the report.

[Start](#start) · [Listing grouping](#listing-grouping) · [Database](#database) · [How it works](#how-it-works) · [Refunds and profit](#refunds-and-profit)<br>
[Test](#test) · [Tools](#tools-and-why) · [Assumptions](#assumptions) · [Next](#with-more-time) · [More documents](#where-things-are)

## Start

> [!TIP]
> For a guided browser walkthrough, run `npm run showcase` after installing dependencies, configuring `.env` and starting PostgreSQL. Open [Demo Hub](http://127.0.0.1:3150/studio/) and select **Start full demo**. The storefront, admin and provider use a separate local database. See [Interactive demo](docs/interactive-demo.md) for the five individual scenarios and direct links.

### Local setup

You need [Node.js](https://nodejs.org) 22.12+ or 24+, and [Docker](https://www.docker.com), running.

```sh
npm ci                 # install, and generate the database client
cp .env.example .env   # settings; the values in it work as they are
npm run db:up          # start PostgreSQL
npm run db:migrate     # create the tables
npm run seed           # load the 570 products, 4 shops and their listings
npm run fake-server    # in a second terminal: the fake eSIM provider, Shopee and Lazada
npm start              # start the system
```

### Website API

`http://localhost:3100/health` then answers `{"status":"ok"}`. The website's listings, with the key from `.env`:

```sh
curl -H "x-api-key: local-website-key-change-me-0000000" http://localhost:3100/website/listings
```

Our website's server sends each paid order with the same key, and gets back the address of the buyer's order page:

```sh
curl -X POST http://localhost:3100/website/orders -H "x-api-key: local-website-key-change-me-0000000" \
  -H "content-type: application/json" \
  -d '{"orderId":"W1001","placedAt":"2026-01-15T03:58:00Z","paidAt":"2026-01-15T03:59:00Z","totalPaidMyr":"14.88",
       "items":[{"itemId":"1","sku":"WEB-CN-DAY-1GB-03D","quantity":1,"unitPriceMyr":"14.88"}]}'
```

Opened in a browser, that address is the buyer's order page. [Trying it by hand](docs/trying-it-by-hand.md) shows it, the admin pages at `http://localhost:3100/admin`, and how to make the fake platforms order, refund and pay, and the fake provider misbehave.

> [!NOTE]
> `npm run seed` can be run again at any time. It adds what is missing and leaves everything else as it is, and it rewrites [docs/listing-grouping.md](docs/listing-grouping.md).
>
> PostgreSQL uses port **5433**. If that is taken, change it in `docker-compose.yml` and in both addresses in `.env`.

## Listing grouping

The full tables, with every option and price, are in [docs/listing-grouping.md](docs/listing-grouping.md). `npm run seed` writes them from the catalogue and the rules in [src/catalog/grouping-rules.ts](src/catalog/grouping-rules.ts). A test fails if that file, or a figure below, is out of date.

| Per shop | Shopee | Lazada | Website |
| :--- | ---: | ---: | ---: |
| Listings | 36 | 16 | 10 |
| Products listed | 570 of 570 | 570 of 570 | 570 of 570 |
| Largest listing | 30 options (limit 50) | 45 options (limit 60) | 120 options (no limit) |
| Widest price range | 5.99× (limit 7×) | 50.38× (no limit) | 79.78× (no limit) |

Every product is sold on every channel, and appears **exactly once in each shop**. No listing breaks a limit.

### What the prices tell us

Prices are cost × 1.5 × 4.00, so a listing's price range depends only on the provider's costs. Comparing products that differ in one thing only:

- **Day passes are priced by days.** 30 days costs 13.86× – 25.19× as much as 1 day, but 3GB a day costs only 1.46× – 2.50× as much as 1GB. So 1GB, 2GB and 3GB a day can share a listing, split by days.

- **Unlimited is a different product.** It costs 2.39× – 4.82× the 1GB day pass of the same length, so next to 1GB it breaks Shopee's 7× within a few days. It gets listings of its own, on every channel but the website.

- **Data plans are priced by data.** 50GB costs 14.95× – 25.56× as much as 1GB, while 30 days costs only 1.13× – 2.00× as much as 3 days. So data plans are split by data, and every duration stays together.

### The rules

Every listing has two tiers, **Data × Days**, even when Data has one option, because adding an option to a published listing is easy and changing its tiers is not. A listing holds one destination and one type, and covers a closed range of data and a closed range of days.

| Channel | Day pass 1/2/3GB | Day pass Unlimited (Hong Kong & Macau: 100GB) | Data plan |
| :--- | :--- | :--- | :--- |
| **Shopee** | 1–3, 4–10, 11–30 days. Hong Kong & Macau sells every day from 1 to 30, so its 11–30 range would hold 60 options; it is split at 20. | 1–7, 8–30 days. China up to 10 days would reach 8.56×. | 1–9GB, 10–50GB |
| **Lazada** | One listing, 1–30 days. Hong Kong & Macau: 1–15, 16–30 days (90 options otherwise). | One listing | One listing |
| **Website** | One listing per destination and type, Unlimited included | | One listing |

- **Shopee shares its boundaries across destinations.** A buyer or a member of staff sees the same split in every country, and a range is split further only where it breaks a limit.

- **Lazada has no price limit,** so its listings are as large as the 60-option limit allows, which keeps sales and reviews together on fewer pages. Unlimited still gets its own listing: it is a different purchase, and it leaves at least 15 free options in every listing.

- **Titles say what is sold**, for example `China eSIM Daily 1/2/3GB · 4–10 Days`. Every description says that the eSIM must be activated within 60 days, and that its days count from the first connection.

- **Hong Kong & Macau.** 30 of its products have `Unlimited` in their code, but their name and allowance say 100GB a day. They are sold as 100GB a day.

How listings stay as they are while the catalogue changes, the alternatives considered, and where the limits come from: [docs/listing-grouping-choices.md](docs/listing-grouping-choices.md).

[↑ Back to top](#esim-product-and-order-system)

## Database

The schema is [prisma/schema.prisma](prisma/schema.prisma), on PostgreSQL.

```mermaid
erDiagram
  Shop ||--o| ShopCredential : "signs in with"
  Shop ||--o{ Listing : sells
  Listing ||--o{ ListingVariation : "has options"
  ProviderProduct ||--o{ ListingVariation : "is sold as"
  Shop ||--o{ Order : receives
  Order ||--o| OrderBuyerPii : "buyer details"
  Order ||--o{ OrderItem : contains
  ListingVariation |o--o{ OrderItem : "sold as"
  OrderItem ||--o{ EsimUnit : "one per eSIM"
  EsimUnit ||--o{ ProviderOrder : "one per purchase attempt"
  Order ||--o{ RefundCase : has
  RefundCase ||--o{ RefundItem : "one per eSIM"
  EsimUnit ||--o{ RefundItem : refunded
  Order ||--o{ FinanceEntry : "money in and out"
  EsimUnit |o--o{ FinanceEntry : "cost of"
```

### Table reference

| Table | Holds | Why it is shaped this way |
|---|---|---|
| `Shop` | One seller account; the website is one too | Several Shopee or Lazada shops can sell the same products, each with its own listings, SKUs and orders. |
| `ShopCredential` | A shop's platform tokens, encrypted | Kept apart from `Shop`, so that reading a shop never reads its tokens. `keyVersion` allows a new key. |
| `ProviderProduct` | The provider's catalogue, as we read it | Cost is `Decimal(12,2)` in USD, never a float. `raw` keeps the provider's record as it came. |
| `Listing`, `ListingVariation` | A product page and its Data × Days options | `code` and `sku` never change; `productCode` can, when the provider replaces a product. The database refuses two options with the same Data × Days, or the same product twice, on one listing. `publishedPriceMyr` is what buyers see now, written only once the platform has accepted it. |
| `Order`, `OrderItem` | What a channel sent us | `@@unique([shopId, externalOrderId])` makes a repeated order land on the same row. An item keeps the product and price it was sold at. |
| `OrderBuyerPii` | Buyer name, phone, email, encrypted | Apart from the order, and deleted 90 days after it was placed, as both platforms require. Region and repeat-buyer flags stay on `Order`. |
| `EsimUnit` | One eSIM: one card of one unit of an item | Quantity 3 makes 3 rows, so each card has its own QR code, cost and refund, and "refund 1 of 3" is simple. |
| `ProviderOrder` | One attempt at buying a card | Each attempt keeps the idempotency key it sent. `activeUnitId` is unique, so the database itself allows only one live purchase per card. |
| `RefundCase`, `RefundItem` | A refund request, and each card in it | Buyer Refund (MYR) and Provider Refund (USD) are kept per card. `activeUnitId` allows one open or approved refund per card. |
| `FinanceEntry` | Every amount of money, in or out | An order's profit is the sum of its rows. Each row has a unique `ref`, so nothing counts twice. |
| `InboundEvent` | Every webhook received | Stored before we reply, deduplicated by a hash of its body, and retried until processed. |

Every status change is an update conditioned on the old status, and a transaction that moves a card or a refund locks the order row first. [docs/design.md](docs/design.md) explains the rest.

## How it works

| Area | Behaviour |
|---|---|
| **Orders in** | Our website's server posts each paid order to `POST /website/orders`. Shopee and Lazada orders arrive by push and by a poll every 10 minutes: pushes make an order fast, and polling makes sure none is missed. Either way the order is read afresh from the platform. |
| **Buying** | One eSIM for each unit, from the provider's `order/create`, with an idempotency key saved before the call and sent again after an unknown answer. The provider's webhook brings the result, and the QR code is stored on the card it belongs to. |
| **Delivery** | The website buyer's order page shows each QR code. On Shopee and Lazada it is sent in the platform chat, which is a stub here. |
| **Prices** | The provider's cost × `PRICE_MARKUP` (1.5) × `USD_TO_MYR` (4.00), unless an admin sets a price for an option in a shop. Changes are pushed to Shopee and Lazada a listing at a time; a listing whose prices would break Shopee's 7× is not published. |
| **Personal data** | Buyers' details are encrypted with `ENCRYPTION_KEY` and deleted 90 days after the order was placed; their region, and whether they bought from the shop before, stay. Logs carry ids only. |

The provider's, Shopee's and Lazada's clients, and what could not be checked without real accounts: [docs/integrations.md](docs/integrations.md).

## Refunds and profit

- **A refund stops that card's service, and only that card's.** A website buyer asks on their order page, and an admin decides. Shopee and Lazada refunds are decided in their seller centres, and the system follows. A platform says how many cards are refunded, not which, so for "1 of 3" the system holds the card that costs us least until an admin confirms it or picks another.

- **Two amounts are recorded apart:** what the buyer got back (Buyer Refund, MYR), and what the provider credits us (Provider Refund, USD), which an admin enters once the provider has answered a request made by hand.

- **An order's profit is the sum of its ledger,** `FinanceEntry`: one row for every amount in or out, each with its source, currency, rate and a unique reference, so that nothing counts twice. Shopee's money comes from its escrow, Lazada's from its finance transactions, the website's from what the buyer paid less the gateway's fee. Everything is in MYR, at a fixed 4.00 per USD. Until a platform has reported all of its money, the profit is shown as estimated.

### Profit by refund scenario

The three kinds of refund on each channel, for a card that sells at RM 60 and costs USD 10 × 4.00 = RM 40. Shopee's fee is RM 6 and Lazada's RM 4.80, both returned with a refund; the website's gateway keeps its RM 1.80. Shopee's is a round 10% for the example, not the 18% configured for estimates: a settled order uses what Shopee reports.

| Profit (MYR) | Shopee | Lazada | Website |
| :--- | ---: | ---: | ---: |
| Refunded before use, the provider returns all | 0.00 | 0.00 | −1.80 |
| Refunded after use, the provider returns USD 3 | −28.00 | −28.00 | −29.80 |
| 1 of 3 cards refunded, the provider returns all for it | 28.00 | 30.40 | 34.60 |

Every rule, with the states a card can be in: [docs/refunds-and-profit.md](docs/refunds-and-profit.md).

### The report, and why this one

**Profit and refund rate by channel, destination and type of plan**, for any range of days. The end of `npm run demo` shows one:

```text
Channel  Destination  Type       Cards  Refunded  Refund rate  Profit
Shopee   China        Day pass       3         1       33.33%    8.35  estimated
Shopee   Singapore    Day pass       3         1       33.33%    5.41
Shopee   Vietnam      Data plan      1         1      100.00%   -4.26
```

It answers the question a seller of eSIMs has every month: **what should we sell more of, reprice, or stop selling, and where?**

Profit rather than sales, because the channels' fees are far apart; the refund rate next to it, because a card refunded after use may never earn its cost back; and the same split as the listings, so that a bad row points at the listings to change. How it counts: [docs/refunds-and-profit.md](docs/refunds-and-profit.md#the-report-and-why-this-one).

[↑ Back to top](#esim-product-and-order-system)

## Test

```sh
npm test
npm run typecheck
```

The tests need the first three steps above. They run the real system on a real PostgreSQL database, because row locks and unique constraints carry much of its correctness; only the time and the outside services are stand-ins.

The tests of orders, refunds and money start from what reaches the system: a website order, a provider webhook, and for Shopee and Lazada either the platform's own pushes and answers, through the real client against the fake platform ([test/shopee.spec.ts](test/shopee.spec.ts), [test/lazada.spec.ts](test/lazada.spec.ts)), or, for what works the same on both, the order as their clients read it. They expect figures worked out by hand.

The tests cover:

| Area | Test coverage |
|---|---|
| **Never buying twice** | Orders sent twice or at once, lost and late answers, the same key refused after a timeout, double clicks, two workers, webhooks repeated or before the answer, a process killed while its purchase is unanswered |
| **Failures** | Each of the provider's refusals, retries with a new key, a success after a failure, an unknown result left to an admin |
| **Shopee** | From Shopee's own pushes and answers, through the real client against the fake Shopee: authorization, tokens refreshed once between two processes, orders, the three kinds of refund, cancellation, settlement, prices and stock |
| **Lazada** | The same from Lazada's: authorization, tokens, a line for each unit, the three kinds of reverse order, cancellation before shipping, settlement paid out in parts, prices and stock, and the signature of Lazada's own example |
| **Refunds** | Every state of a card, refund against purchase and delivery, a refund approved while its card is being sent, 1 of 3, cancellations, stale and repeated notices, cards used after a refund |
| **Money** | Every ledger row of the nine cases above, settlement in parts, refunds after settlement, rounding, the report |
| **Listings** | Each limit, the 7× to the sen, all 570 products exactly once per shop, prices and stock, two price changes at once |
| **The edges** | Signatures, encryption, logs without personal data, the admin's login, and no QR code of a held or refunded card on any page |

### Checks after each test

After each test of orders and refunds, these must hold:

- every eSIM the provider sold has exactly one cost row, and no eSIM is on two cards;
- no hidden QR code is shown;
- an unpaid order has no card, and every card of a paid, cancelled order has an approved refund or was never bought, with no purchase left to make;
- every message we received is done, still to be tried, or given up for an admin, and one an admin ignored stays so;
- a refund an admin must confirm a card for offers one.

One more test runs the demo, twice.

> [!IMPORTANT]
> Four tests run two instances of the system side by side, which it does not do, and show what would go wrong: a card sent twice, an older settlement figure saved over a newer one, and two listing prices out of order. They are marked as expected to fail (`it.fails`), and the problems are listed under [With more time](#with-more-time).

The tests create their own database, `esim_test`, and empty it as they go, so they refuse to run on a database whose name does not end in `_test`.

On Windows, start them from `D:\...` rather than `d:\...`: from a lower-case drive letter, Vitest loads nothing and reports a `SyntaxError`.

## Tools, and why

| Choice | Why |
|---|---|
| **TypeScript, NestJS** | The assignment asks for JavaScript or TypeScript. Nest's modules give each area (orders, refunds, finance, each channel) its own boundary and its own wiring, and its testing module lets the tests swap the clock, the provider and the marketplaces for stand-ins. |
| **PostgreSQL 17, in Docker** | Row locks, unique constraints and exact decimals carry most of the correctness: one purchase per card, one refund per card, one ledger row per amount. One command starts it on any machine. |
| **Prisma 7, with `@prisma/adapter-pg`** | Required by the assignment. Its three packages are pinned to one version, 7.10.1, since npm's latest `prisma` is a release candidate. Row locks are taken with `SELECT … FOR UPDATE` through it. |
| **zod** | Checks everything that comes from outside (the provider, Shopee, Lazada, the website, the admin pages) after its signature, so the rest of the code only sees our own types. |
| **Vitest, supertest** | Tests run the real application over HTTP against a real database. |
| **React, Vite, Ant Design** | The admin pages are tables and forms, which Ant Design provides ready to use; Vite builds them into the same server. |
| `node:crypto` | Signatures and AES-256-GCM encryption, without another library. |

### Background work

Everything runs in one Node process. Background work (buying, delivering, polling, settlement, checks) is a timer loop, and the database is its queue: every job reads what is due from the tables, so a restart loses nothing. At this volume a separate queue would add a moving part and no safety.

The exception is small: the updates of each listing's prices and stock wait in memory for the one before to be answered, so that the platform takes them in order; one lost in a restart is sent by the next minute's job.

[↑ Back to top](#esim-product-and-order-system)

## Assumptions

### Fees and payments

- **The exchange rate is fixed at 4.00, and the channels' fees are placeholders:** Shopee 18%, Lazada 8% and the website's payment gateway 3% (`FEE_RATE_*`). Real fees vary by category and campaign. They only make the estimate before a platform reports its money, and flag a price below cost; the profit of a settled order uses the platform's own figures.

- **A platform returns its fee with a refund; the website's gateway does not.**

- **Our website calls us only after the buyer has paid**, and paying a website buyer back happens in its payment gateway, outside this system.

### Marketplace operations

- **The seller creates each Shopee and Lazada listing in its Seller Centre** with our codes and SKUs; the system finds them by SKU, then sets their prices and stock. Creating listings through the APIs is left for later.

- **A QR code sent in a platform chat cannot be taken back.** If such a card is refunded, the system stops it at the provider when the provider allows it, and checks refunded cards daily; one it cannot stop goes to an admin. On the website, the QR code is simply hidden.

- **Sending the eSIM in the chat and marking an order shipped are stubs** on Shopee and Lazada, as agreed: they log ids only. So is Lazada's `DeliverDigital`, which a real Lazada order needs before it counts as settled.

### Catalogue and provider

- **All 570 products are sold.** The assignment allows dropping some, but none breaks a limit. Hong Kong & Macau's 30 "Unlimited" products are sold as the 100GB a day their name and allowance say.

- **The provider's arrays are signed with their index as a key**, as [docs/integrations.md](docs/integrations.md#the-provider) explains.

- **A provider product code always means the same plan.** The provider's documents call `productCode` unique and unchangeable, so a listed option keeps its product: one whose destination, days or data changed under the same code would sell as before.

- What could not be checked without real accounts is listed in [docs/integrations.md](docs/integrations.md), under Shopee and Lazada.

## With more time

### Platform integrations

- **Send the eSIM** in Shopee's and Lazada's chats, mark orders shipped, and tell Lazada an order is delivered, so that its orders settle.

- **Create and update listings** through the platforms' APIs, instead of in their Seller Centres.

- **Confirm the points** [docs/integrations.md](docs/integrations.md) lists as unchecked with a sandbox account on each platform and the provider.

- **Read the real fee** of each order from the platform before settlement, and take a daily exchange rate.

### Operations and access

- **Replace a faulty eSIM**, warn before the provider balance runs out (`account/balance`), and keep the encryption key in a KMS.

- **Several admin accounts** with their own roles, and a record of who did what.

### Concurrency and recovery

- **Run several processes.** Five things assume one, and each would need a database lock or check first: two processes could send the same card in the chat, save an older settlement figure over a newer one, send a listing's prices out of order, both mark an order shipped, and each count failed admin logins on its own.

- **Close the gaps left in one process.** A first settlement reading from before a refund no larger than the platform's fee still settles the order, off by at most that refund unless the figures change within 30 days. A price update that timed out, if the platform applies it after a later one succeeded, goes unnoticed, as prices are not read back.

## Where things are

### Documentation and demo

| Path | What it is |
|---|---|
| [`docs/design.md`](docs/design.md) | The design, and why it is what it is |
| [`docs/listing-grouping.md`](docs/listing-grouping.md) | Every listing, option and price, written by `npm run seed` |
| [`docs/listing-grouping-choices.md`](docs/listing-grouping-choices.md) | How the grouping stays stable, the alternatives considered, the limits' sources |
| [`docs/integrations.md`](docs/integrations.md) | The provider, Shopee and Lazada: endpoints, signatures, tokens, open questions |
| [`docs/refunds-and-profit.md`](docs/refunds-and-profit.md) | Refunds, profit and the report, in full |
| [`docs/trying-it-by-hand.md`](docs/trying-it-by-hand.md) | The buyer's order page, the admin pages, the fakes, `npm run demo` |
| [`docs/interactive-demo.md`](docs/interactive-demo.md) | The guided browser demo, `npm run showcase` |
| [`video/demo.mp4`](video/demo.mp4) | One order followed to the ledger, in 2½ minutes |
| [`docs/provider-api.md`](docs/provider-api.md), [`data/provider-products.json`](data/provider-products.json) | The assignment's provider API and catalogue, unchanged |

### Source and tests

| Path | What it is |
|---|---|
| [`admin-ui/`](admin-ui/) | The admin pages, in React |
| [`demo/`](demo/) | `npm run demo` |
| [`fake-server/`](fake-server/) | The fake eSIM provider, Shopee and Lazada |
| [`prisma/`](prisma/) | Database schema, migrations, seed |
| [`src/`](src/) | The system |
| [`test/`](test/) | Tests |

[↑ Back to top](#esim-product-and-order-system)
