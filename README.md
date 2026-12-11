# eSIM product and order system

Sells one provider's 570 eSIMs on our website, Shopee MY and Lazada MY. The design is in [docs/design.md](docs/design.md).

## Start

You need [Node.js](https://nodejs.org) 22.12+ or 24+, and [Docker](https://www.docker.com), running.

```sh
npm ci                 # install, and generate the database client
cp .env.example .env   # settings; the values in it work as they are
npm run db:up          # start PostgreSQL
npm run db:migrate     # create the tables
npm run seed           # load the 570 products, 4 shops and their listings
npm run fake-server    # in a second terminal: the fake eSIM provider
npm start              # start the system
```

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

The system buys each eSIM from the provider at `PROVIDER_BASE_URL`, which by default is the fake provider: a small process in [fake-server/](fake-server/) that imitates [the provider's API](docs/provider-api.md), because there is no real account to try it with. It sells, then sends its webhook a second later to `POST /webhooks/provider`, signed with `PROVIDER_SECRET`; the order page then shows the QR code. Its signature code is its own, not the system's. Tests also make it misbehave: answer late, notify before answering, refuse a retried key with 4010, fail and then succeed, notify three times, or never notify.

Shopee and Lazada orders arrive by push and by a poll every 10 minutes, since pushes can be lost; either way the order is read afresh, and bought once paid. Each card is sent in the platform chat as soon as it is issued, and the order is marked shipped once nothing is left to send. Until the Shopee and Lazada clients are written, both run through an in-memory stand-in, which holds no orders outside the tests.

A buyer asks for a refund from their order page (`POST /orders/<token>/refunds` with `{"requestId":"R1","cards":["<card id>"]}`) and can take it back (`DELETE /orders/<token>/refunds/<id>`). Meanwhile only those cards are held: not bought, not delivered, their QR codes hidden. Approved, a card stops for good. An unused card is refunded in full; a used one, or one the provider cannot tell about, needs an amount from the admin. What the buyer got back (Buyer Refund) and what the provider credits (Provider Refund, in USD) are recorded apart. Refunded cards are checked every day, and ended at the provider if somebody uses them.

Shopee and Lazada refunds are decided in their seller centers; we read them with each order and follow. A platform says how many cards are refunded, not which, so for "1 of 3" the system holds the card that costs us least (not bought, then not delivered, then not used) until an admin confirms that one or picks another. Until then nothing is stopped for good. With nothing to choose, it confirms by itself. The platform's refund total is shared out over the cards, to the sen. An order the platform cancels is refunded in full: every card not refunded yet, and every request still open.

An order's profit is the sum of its ledger: every amount in or out, with its source, currency and rate. The website's income and gateway fee are recorded when the order comes; Shopee's and Lazada's are what the platform says it paid, read once a day until it has reported all of it, and for 30 days after a refund, since a platform then corrects its figures. Until then, or while a card is still to be bought, the profit is shown as estimated: what the buyer paid and did not get back, less the channel's fee (`FEE_RATE_*`) and the cards' cost. An estimate is never stored. A Provider Refund not recorded yet is listed as awaited, which is not the same as 0.

Prices are the provider's cost × `PRICE_MARKUP` × `USD_TO_MYR` unless an admin sets one, and are published one listing at a time. A cost change that moves a price by more than 20% waits for an admin, a listing whose prices would break Shopee's 7× stops publishing, and a price that falls below cost after the channel's fee (`FEE_RATE_*`) is flagged. A product the provider stops selling goes out of stock everywhere, its listing kept. The product list is read once a day, every page before anything changes.

Buyers' details are encrypted with `ENCRYPTION_KEY` and deleted 90 days after the order was placed; their region, and whether they bought from the shop before, stay. Logs carry ids only.

`npm run seed` can be run again at any time. It adds what is missing and leaves everything else as it is, and it rewrites [docs/listing-grouping.md](docs/listing-grouping.md).

PostgreSQL uses port 5433. If that is taken, change it in `docker-compose.yml` and in both addresses in `.env`.

## Test

```sh
npm test
npm run typecheck
```

The tests need the first three steps above. They create their own database, `esim_test`, and empty it as they go, so they refuse to run on a database whose name does not end in `_test`.

## Listing grouping

The full tables, with every option and price, are in [docs/listing-grouping.md](docs/listing-grouping.md). `npm run seed` writes them from the catalogue and the rules in [src/catalog/grouping-rules.ts](src/catalog/grouping-rules.ts). A test fails if that file, or a figure below, is out of date.

| | Shopee | Lazada | Website |
|---|---|---|---|
| Listings | 36 | 16 | 10 |
| Products listed | 570 of 570 | 570 of 570 | 570 of 570 |
| Largest listing | 30 options (limit 50) | 45 options (limit 60) | 120 options (no limit) |
| Widest price range | 5.99× (limit 7×) | 50.38× (no limit) | 79.78× (no limit) |

Every product is sold on every channel, and appears exactly once in each shop. No listing breaks a limit.

### What the prices tell us

Prices are cost × 1.5 × 4.00, so a listing's price range depends only on the provider's costs. Comparing products that differ in one thing only:

- **Day passes are priced by days.** 30 days costs 13.86× – 25.19× as much as 1 day, but 3GB a day costs only 1.46× – 2.50× as much as 1GB. So 1GB, 2GB and 3GB a day can share a listing, split by days.
- **Unlimited is a different product.** It costs 2.39× – 4.82× the 1GB day pass of the same length, so next to 1GB it breaks Shopee's 7× within a few days. It gets listings of its own, on every channel but the website.
- **Data plans are priced by data.** 50GB costs 14.95× – 25.56× as much as 1GB, while 30 days costs only 1.13× – 2.00× as much as 3 days. So data plans are split by data, and every duration stays together.

### The rules

Every listing has two tiers, **Data × Days**, even when Data has one option, because adding an option to a published listing is easy and changing its tiers is not. A listing holds one destination and one type, and covers a closed range of data and a closed range of days.

| | Day pass 1/2/3GB | Day pass Unlimited (Hong Kong & Macau: 100GB) | Data plan |
|---|---|---|---|
| **Shopee** | 1–3, 4–10, 11–30 days. Hong Kong & Macau sells every day from 1 to 30, so its 11–30 range would hold 60 options; it is split at 20. | 1–7, 8–30 days. China up to 10 days would reach 8.55×. | 1–9GB, 10–50GB |
| **Lazada** | One listing, 1–30 days. Hong Kong & Macau: 1–15, 16–30 days (90 options otherwise). | One listing | One listing |
| **Website** | One listing per destination and type, Unlimited included | | One listing |

- **Shopee shares its boundaries across destinations.** A buyer or a member of staff sees the same split in every country, and a range is split further only where it breaks a limit.
- **Lazada has no price limit,** so its listings are as large as the 60-option limit allows, which keeps sales and reviews together on fewer pages. Unlimited still gets its own listing: it is a different purchase, and it leaves at least 15 free options in every listing.
- **Titles say what is sold**, for example `China eSIM Daily 1/2/3GB · 4–10 Days`. Every description says that the eSIM must be activated within 60 days, and that its days count from the first connection.
- **Hong Kong & Macau.** 30 of its products have `Unlimited` in their code, but their name and allowance say 100GB a day. They are sold as 100GB a day.

### Built for change

- **A listing's code is made from its ranges** (`CN-DAY-1-3GB-04-10D`), and a SKU from its shop, product and option (`SP1-CN-DAY-3GB-07D`). Neither ever changes. The provider product behind a SKU can.
- **A new product inside a range** becomes one more option on its listing. Nothing else changes, not even the title.
- **A product outside every range** stops `npm run seed`, naming the product. Adding a range for it creates a new listing; the old listings stay as they are. Published listings are never split, merged or regrouped.
- **Limits are configuration** per channel. A listing that would break one stops the command, naming the listing, the limit and the prices, and nothing is saved in any shop.

### Considered and not adopted

| Alternative | Why not |
|---|---|
| Fewest listings, searched per destination | Every destination gets different boundaries (China 1–4 / 5–15 / 20–30, for example), so buyers and staff see a different split in every country. |
| Shopee ranges aligned to weeks: 1–3, 4–7, 8–14, 15–30 (40 listings) | One more boundary, so more durations a buyer compares across two listings (12 and 15 days end up apart). Hong Kong & Macau reaches 48 of 50 options. |
| Other Hong Kong & Macau boundaries: 1–5, 6–15, 16–30 (35 listings) | Breaks the shared boundaries; 45 options and 5.96× leave less room. |
| Unlimited listings with one tier | Adding an option later would change the tiers of a published listing. |
| One Shopee listing per destination, with an inflated original price and a discount | Shopee Malaysia applies the 7× limit to discounted prices too. It does not solve the 50-option limit either, and it relies on promotions that expire. |
| Lazada copies Shopee (36 listings) | Safest if Lazada tightens its rules, but spreads sales over twice as many pages for nothing today. |
| Lazada at its largest (11 listings, Unlimited mixed in) | Exactly 60 options leaves no room to add one, and it mixes two purchases. |

### Limits used

The grouping uses the assignment's limits. Shopee's and Lazada's own documents differ in places, which is one more reason the limits are configuration:

| Limit | Used | Found in the platforms' documents |
|---|---|---|
| Shopee tiers | 2 | 2 (Shopee MY Seller Education Hub) |
| Shopee options per listing | 50 | 100 on Shopee Singapore, possibly for fashion only |
| Shopee price range | 7× | 7×, on the price and on the discounted price (Shopee MY Seller Education Hub) |
| Lazada tiers | 2 | 2 (Open Platform, `VARIATION_SIZE_LIMIT`) |
| Lazada options per listing | 60 | No total found; at most 50 options per tier (`OPTIONS_SIZE_LIMIT`) |

One price looks odd and is kept as the provider sets it: China's 1GB data plan costs more for 5 days (RM 8.76) than for 7 days (RM 8.40).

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

## Where things are

| Path | What it is |
|---|---|
| `docs/design.md` | The design, and why it is what it is |
| `docs/listing-grouping.md` | Every listing, option and price, written by `npm run seed` |
| `docs/provider-api.md`, `data/provider-products.json` | The assignment's provider API and catalogue, unchanged |
| `fake-server/` | The fake eSIM provider |
| `prisma/` | Database schema, migrations, seed |
| `src/` | The system |
| `test/` | Tests |
