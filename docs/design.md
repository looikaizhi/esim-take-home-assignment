# eSIM product and order system: design

We sell 570 provider eSIMs through our website, Shopee MY and Lazada MY. For every eSIM a buyer orders, the system buys one from the provider, delivers it, handles refunds and shows the profit.

Three goals decide most of what follows:

1. **Never buy twice.** A duplicate, a retry or a crash must not buy a second eSIM for the same unit.
2. **Never lose money silently.** Every eSIM we pay for has a recorded cost, even when the buyer has already been refunded.
3. **Keep listings stable.** A listing that has collected sales and reviews is never torn down.

## Contents

1. [Words used here](#1-words-used-here)
2. [Stack and structure](#2-stack-and-structure)
3. [Listing grouping](#3-listing-grouping)
4. [Database](#4-database)
5. [Pricing and stock](#5-pricing-and-stock)
6. [Order intake](#6-order-intake)
7. [Buying the eSIM](#7-buying-the-esim)
8. [Delivery](#8-delivery)
9. [Refunds](#9-refunds)
10. [Profit and report](#10-profit-and-report)
11. [External integrations](#11-external-integrations)
12. [Security and personal data](#12-security-and-personal-data)
13. [API and admin pages](#13-api-and-admin-pages)
14. [Tests](#14-tests)
15. [Build order](#15-build-order)
16. [Assumptions and open facts](#16-assumptions-and-open-facts)

## 1. Words used here

| Word | Meaning |
|---|---|
| **Shop** | One seller account. The website is also a shop. Several Shopee or Lazada shops are supported. |
| **Listing / variation** | A product page / one Data × Days option on it. A variation sells exactly one provider product. |
| **Card** | One eSIM for one unit of an order item (`EsimUnit`). Quantity 3 makes 3 cards. |
| **Attempt** | One try at buying a card (`ProviderOrder`). Each attempt has its own idempotency key. |
| **Held** | A card with a refund still waiting for a decision. Held is worked out from the refund; it is not a status. |
| **Stopped** | A card whose refund is approved. It is not bought, not delivered and not shown again. |
| **Buyer Refund / Provider Refund** | What the buyer got back (MYR) / what the provider credited us (USD). |
| **Order lock** | `SELECT … FOR UPDATE` on the `Order` row. See [section 4](#4-database). |

## 2. Stack and structure

| Choice | Why |
|---|---|
| TypeScript, NestJS 12 | The assignment asks for JS/TS. Nest modules give each area a clear boundary, and its template ships with Vitest. |
| PostgreSQL 17 (Docker) | Row locks, unique constraints and exact decimals carry most of the correctness here. |
| Prisma 7.10.1 | Required. `prisma`, `@prisma/client` and `@prisma/adapter-pg` are pinned to one version, because npm `latest` for `prisma` is an 8.0 release candidate. |
| zod | Validates everything that enters from outside. |
| React + Vite + Ant Design | The admin pages are mostly tables and forms. |

Everything runs in one Node process. Background work is a plain timer loop that calls `runOnce()`, and the database is the job queue. With this order volume, a separate queue would add a moving part without adding safety.

```text
prisma/            schema, migrations, seed
src/
  catalog/         product sync, grouping rules, listings
  pricing/         price calculation, publishing, limit checks
  orders/          order intake from every channel
  fulfilment/      buying and delivering cards
  refunds/         refund cases, stopping cards
  finance/         ledger, profit, report
  provider/        provider client, signature, webhook
  channels/        shopee/, lazada/, website/
  admin/           login, admin API, to-do list
  shared/          money, crypto, clock, config, database
admin-ui/          React app: admin pages and the buyer order page
fake-server/       imitates the provider, Shopee and Lazada
test/
```

External field names stay inside `provider/` and `channels/`. The rest of the code uses our own types.

## 3. Listing grouping

The grouping script prints the full tables into `docs/listing-grouping.md` (build stage 1).

| | Shopee | Lazada | Website |
|---|---|---|---|
| Listings | 36 | 16 | 10 |
| Products covered | 570 | 570 | 570 |
| Largest listing | 30 (limit 50) | 45 (limit 60) | 120 |
| Widest price range | 5.99× (limit 7×) | 50.38× (no limit) | 79.78× (no limit) |

The rules, as configuration per channel:

- Every listing has two tiers, **Data × Days**, even when Data has one option. Adding an option later is easy; changing the tier structure of a live listing is not.
- **Shopee.** Day passes of 1/2/3GB split at 1–3, 4–10 and 11–30 days. Hong Kong & Macau splits the last band at 20 days, because it would otherwise hold 60 SKUs. Unlimited (100GB/day in Hong Kong & Macau) splits at 1–7 and 8–30 days. Data plans split into 1–9GB and 10–50GB.
- **Lazada.** Per destination: 1/2/3GB, Unlimited, and data plans. Hong Kong & Macau 1/2/3GB splits at 15 days.
- **Website.** One listing per destination and type.

**Stability.** A listing's code holds its band and never changes. A new duration inside a band becomes one more option; anything outside every band becomes a new listing.

**Titles** say what is sold: `China eSIM Daily 1/2/3GB · 4–10 Days`. Every description states that the eSIM must be activated within 60 days and that days count from the first connection.

**SKU.** `<shop>-<destination>-<type>-<data>-<days>`, for example `SP1-CN-DAY-3GB-07D`. The SKU never changes, but the provider product behind it can.

The generator is a declarative band table plus a validator. It fails the build if a limit is broken, a product is missing, or a product appears twice.

## 4. Database

The schema is [prisma/schema.prisma](../prisma/schema.prisma).

Why it has this shape:

- **Order → OrderItem → EsimUnit → ProviderOrder.** One row per physical eSIM is what makes "refund 1 of 3", per-card QR codes and per-card cost simple. One row per attempt keeps every idempotency key we ever sent.
- **`activeUnitId`, twice.** PostgreSQL lets a unique column hold many NULLs. So on `ProviderOrder` the database itself allows only one live purchase per card, and on `RefundItem` only one live refund per card. A double click cannot get past it.
- **Order lock.** A transaction that moves a card, or opens or decides a refund, locks the order row first. "Held" lives in another table than the card, so without this lock a delivery and a refund request could pass each other unseen.
- **Conditional updates.** Each status change names the old status (`updateMany where status = …`). Zero rows means somebody else got there first, so the code stops.
- **No external call inside a transaction.** The one exception is a shop token refresh, because Shopee refresh tokens work only once ([section 12](#12-security-and-personal-data)).

## 5. Pricing and stock

`target price = admin override, otherwise net price × 1.5 × 4.00`, rounded once, half up, to RM 0.01. The markup and exchange rate are configuration.

`publishedPriceMyr` is the price buyers see on that channel. It is written only after the platform has accepted it (for the website, immediately). A job compares it with the target and publishes the difference:

| Situation | What happens |
|---|---|
| Admin sets an override | Published straight away |
| Cost changed, price moves 20% or less | Published automatically |
| Cost changed, price moves more than 20% | Waits for an admin; the old price stays. A provider typo must not make us sell below cost. The admin approves the price they saw; it is checked again when the listing's turn comes, and if the cost changed meanwhile it waits again. |
| An override would break Shopee's 7× | Rejected |
| A cost change would break Shopee's 7× | That listing stops publishing and appears in the to-do list |
| The platform rejects the push, or its answer is lost | Shown, and the job sends it again, even at the same price: the platform may have taken it. A price push and a stock push each keep their own error (`priceError`, `stockError`), so one failing never hides the other. |
| Price after channel fees is below cost | Appears in the to-do list: the planned price, and the one buyers still see while a new one is not published |

Prices go out one listing per call, so a half-finished update cannot break the 7× limit.

The pushes of one listing, its prices and its stock, go one at a time, each planned once the one before is answered. Two admins, or an admin and the job, can otherwise leave `publishedPriceMyr` at an older price than the platform's, or the platform at an older price than `publishedPriceMyr`; the job would never notice the second. The queue is in memory, which holds because there is one process. Not covered: a push we gave up on after its timeout that the platform still applies later; that would need reading the platform's prices back.

**Product sync** runs daily. If the provider stops selling a product, its variations go out of stock and the listing stays. Products are marked inactive only after every page has been read successfully, and no product is listed twice: pages that shifted while they were read can repeat one and leave another out.

## 6. Order intake

| Channel | How an order arrives |
|---|---|
| Website | Our website's server calls `POST /website/orders` after payment |
| Shopee, Lazada | Push notification, plus a poll every 10 minutes |

No webhook is guaranteed to arrive: Lazada stops after 12 retries, and pushes stop when an authorisation expires. So pushes make us fast and polling makes us complete.

1. Check the signature on the raw body, store the event, then reply. If storing fails we do not reply with success, so the sender retries.
2. The event only says that something changed. We fetch the current order, so a late or out-of-order message cannot apply old data.
3. The poll window starts 10 minutes before the last successful poll, so a stopped server catches up by itself; until a poll of a shop first succeeds, 10 minutes before its first try. A Lazada list that gets shorter while its pages are read is read again, up to 3 times, and every reading counts.
4. A paid order read without its items is read again, not kept.
5. An event an admin ignores or retries while it is being handled stays as the admin left it.

What the order's state leads to:

| Order | Action |
|---|---|
| Not paid | Recorded only |
| Paid | One card per unit, each with a purchase attempt |
| Unknown SKU | Cards are created but not bought. An admin picks the product. Other items continue. |
| Items or quantity changed after payment | Nothing is bought or removed. `reviewNote` is set for an admin. |
| Cancelled | Treated as a full refund ([section 9](#9-refunds)). A cancelled order never buys again. One paid before it was cancelled is a paid sale, even when we first read it cancelled; cash on delivery cancelled was never paid. |
| An item cancelled alone (Lazada) | Never bought. The order and its refunds are saved in one transaction; while its refunds cannot be read, a new order with such an item is not saved, and is read again. |
| More than 100 eSIMs | The website's is refused (400). A platform's is kept, buys nothing, and `reviewNote` is set for an admin. |

The same website order sent twice returns the first result. The same id with different content returns 409. When more requests come at once than the database has connections for, the ones that cannot start in time get 503 with `Retry-After`. Every request that changes something can be sent again: done once, it does nothing the second time.

## 7. Buying the eSIM

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> PURCHASING: worker starts buying
  PURCHASING --> ISSUED: eSIM arrives
  ISSUED --> DELIVERED: sent to the buyer
  PURCHASING --> QUEUED: failed, retry later
  PURCHASING --> FAILED: failed, needs an admin
  FAILED --> QUEUED: admin retries
  QUEUED --> CANCELLED: refunded
  FAILED --> CANCELLED: refunded
  PURCHASING --> REFUNDED: refunded, eSIM arrives
  PURCHASING --> CANCELLED: refunded, purchase fails
  ISSUED --> REFUNDED: refunded
  DELIVERED --> REFUNDED: refunded
```

**One attempt:**

1. Order lock. Check that the card may be bought, move it to PURCHASING, push `nextRunAt` 2 minutes ahead, commit. If the process dies now, the job runs again by itself.
2. Call the provider, outside any transaction, with a 10-second timeout.
3. Save the answer.

| Answer | Meaning | Next |
|---|---|---|
| Accepted | The eSIM will follow by webhook | SUBMITTED. If nothing arrives in 10 minutes, ask the provider (`order/orders`). |
| Unknown: timeout, 5xx, `subCode` 5000, any unrecognised code | It may have been bought | **Same key** again. After 10 tries, an admin decides. |
| Rejected: 5044, 4000 | Temporary failure | New attempt with a **new key** after 5, 15 and 30 minutes, then FAILED |
| Rejected: 4010 | Our balance is too low | FAILED. Top up, then retry in bulk. |
| Rejected: 4001, 4009, 4013 | The product cannot be bought | FAILED. Change the product or refund. |

**A rejection after an unknown answer is not trusted.** The first call may have bought the eSIM and emptied the balance, which is exactly why the second call says 4010. We look the order up first; if it cannot be found, an admin confirms before a new key is used. A failure webhook for that key is final.

**When an eSIM arrives**, the webhook handler works in this order:

1. Save the cost and mark the attempt ISSUED, whatever state the card is in. This may happen before the create call has returned.
2. Then decide the card: ISSUED normally, or REFUNDED if its refund was approved meanwhile. If the card already has an eSIM or no longer needs one, the attempt becomes EXTRA and an admin asks the provider for the money back.

**Every card state against every event:**

| Card | Refund requested | Refund approved | Refund rejected | eSIM arrives | Purchase fails | Admin retries |
|---|---|---|---|---|---|---|
| QUEUED | Not bought | CANCELLED | Bought | From an older attempt: use it, cancel the waiting one | Ignored | Refused |
| PURCHASING | Look up only, no new purchase | Waits for the result | Continues | ISSUED, or REFUNDED if approved | QUEUED or FAILED, or CANCELLED if approved | Refused |
| ISSUED | Not delivered | REFUNDED | Delivered | Duplicate: ignored | Ignored | Refused |
| DELIVERED | QR code hidden | REFUNDED | QR code shown | Duplicate: ignored | Ignored | Refused |
| FAILED | Retry refused | CANCELLED | Stays FAILED | From an older attempt: ISSUED | Ignored | QUEUED |
| CANCELLED | – | – | – | EXTRA | Ignored | Refused |
| REFUNDED | – | – | – | Duplicate: ignored. Another attempt: EXTRA | Ignored | Refused |

## 8. Delivery

Each card is delivered as soon as it is issued.

| Channel | How |
|---|---|
| Website | The buyer's order page shows the QR code. The page address holds a random token. |
| Shopee, Lazada | The QR code goes into the platform chat (stubbed). No outside link, because Lazada's published policies restrict them. |

The message says which card it is ("Card 1 of 3", counted across the same SKU in the order), the plan, the last activation date and the LPA text, since a buyer often cannot scan their own screen.

`deliveryStartedAt` is saved before sending. If the process dies mid-send, the same card is sent again, which is harmless, and a refund treats it as already delivered.

**An order is marked shipped** when at least one card is DELIVERED and none is still QUEUED, PURCHASING, ISSUED or FAILED. Refunded cards do not block it.

## 9. Refunds

**A refund stops that card's service.** Other cards in the order are not affected. Every refunded card records a Buyer Refund and a Provider Refund, separately.

| Card | While requested | Approved | Rejected or withdrawn |
|---|---|---|---|
| Not bought | Do not buy | Cancelled, no cost | Buy |
| Being bought | Too late to stop; record the cost, do not deliver | Never delivered, ask the provider for a refund | Deliver |
| Bought | Do not deliver | Never delivered, ask the provider for a refund | Deliver |
| Delivered | Hide the QR code, check usage | Hidden for good, ask the provider for a refund; terminate if in use | Show it again |

**Who approves.** Shopee and Lazada refunds are decided in their seller centers, and we follow the result. Website refunds are decided in our admin pages. An admin can also open one, for example when we cannot supply the eSIM.

**Once per card.** A Lazada order item is one card, and is refunded at most once: the platform reports its items and its reverse order lines apart, in any order, so a refunded item is one refund of its own that carries on the request it answers. That request read again in an older answer finds this refund, and holds nothing more; one saved apart before the refund was known ends, and lets its card go.

**Which card.** On the website, the buyer picks. On Shopee and Lazada, an admin picks, because the platform only reports a quantity. Until then the system holds the card that costs us least (not bought, then not delivered, then unused). With no choice to make, it picks by itself. **Nothing is terminated or hidden for good until the card is confirmed.**

**Has it been used?**

| Card | Counts as | Website refund |
|---|---|---|
| Not installed | Unused | Full by default |
| Installed, never connected, or status unknown | Unclear | Admin types the amount |
| Connected (ACTIVATED, INUSE, USED) | Used | Admin types the amount |

When the provider does not know a card, or cannot be asked, a use it told us of before still counts: the admin is not asked to look again for a use the system already knows of. Nothing else it told us before is taken as certain.

A Buyer Refund cannot exceed what was paid for that card. The admin approves with the usage they saw; if a card has been used since, which is checked again under the order lock, the approval is refused and they look again. A notice of use that arrives while the provider is being asked counts over its answer. Statuses come with the provider's time, and of two with the same time the one that says the card was used more stands: a use is never hidden by a status that did not see it.

**Provider Refund.** The provider has no refund API. The refund page tracks each card as *not requested*, *waiting* or *recorded*, and lists the order numbers and ICCIDs to send to the provider. The amount is in USD and converts at the rate of the original cost. "Not recorded" and "0" are different.

**Cards still in use.** A job calls `order/terminate` for stopped cards that are INUSE, including those already in use when the refund was approved. Some card types refuse (`6001`), and an unused card cannot be terminated at all. A buyer who saved the QR code could still use it, so stopped cards are checked daily, and the request to the provider asks them to void the card. A card the provider cannot answer about is passed over until the next day; three in a row mean the provider is down, and the check goes on after them an hour later.

**Platform cancellation** is a refund case with the id `CANCEL`, for the cards that have no refund yet. It also approves any request still open on that order. The buyer keeps nothing of a cancelled order, whatever a refund approved before it said. An order that was never paid is not a refund. Reading a cancelled order again changes nothing, unless a refund's total does.

## 10. Profit and report

**Profit is the sum of the order's `FinanceEntry` rows.** Each row has a unique `ref`, so nothing counts twice; a corrected amount updates its own row.

| Money | Source | When |
|---|---|---|
| Shopee income | Escrow amount of the order | Settlement. Read again after a refund. |
| Lazada income | Finance transactions of the order | Settlement |
| Website income | Amount paid, and minus the gateway fee | Order received |
| Website Buyer Refund | Admin approval | Approval |
| eSIM cost | Net price × exchange rate, both saved with the attempt | eSIM arrives |
| Provider Refund | Admin | Recorded |

Shopee and Lazada Buyer Refunds reach profit only through the platform's own numbers.

**Estimated or settled.** Until the channel has reported all its money (`settledAt`), or while a card is still to be bought, we show an *estimated* profit:

`(buyer paid − Buyer Refunds) × (1 − fee rate) − cost of bought cards − expected cost of cards still to buy + Provider Refunds`

For 30 days after a refund is approved, or after its total changes, the platform's figures may not count it yet, and such figures do not settle the order: the same as the last ones read, or more than the buyer paid less the Buyer Refunds. An order already settled after the refund is estimated again when its figures come to more than the buyer kept; figures the same as before do not undo it. A first reading from before a refund no larger than the platform's fee passes this check; the profit is then off by at most that refund, and is corrected if the figures change within the 30 days. A platform-funded voucher can make correct figures come to more than the buyer kept; such an order settles once the 30 days are over. Its money is read once more after the 30 days, for a correction made after the last reading within them; until that reading succeeds, for up to 30 days more.

A cancelled order's buyer keeps nothing, whatever its refunds said before ([section 9](#9-refunds)).

For a website order the income rows are real from the start, so only the expected cost is estimated. Estimates are calculated on demand and never stored.

**Worked example.** One card sells at RM 60 and costs USD 10 × 4 = RM 40. Platform figures are after settlement. Fees are RM 6 on Shopee, RM 4.80 on Lazada (both returned when the platform refunds) and RM 1.80 on the website (not returned).

| Case | Shopee | Lazada | Website |
|---|---|---|---|
| Refunded before use, provider returns all | 0.00 | 0.00 | −1.80 |
| Refunded after use, provider returns USD 3 | −28.00 | −28.00 | −29.80 |
| 3 cards, 1 refunded, provider returns all for it | 28.00 | 30.40 | 34.60 |

**Report: profit and refund rate by channel × destination × type**, for a date range. It shows which of our listings earn money and which sell well but lose it again to refunds, and it uses the same split as the grouping.

- The day is the day the order was placed, Malaysia time, and refunds count back to that day. A past month can therefore change; the page says so.
- Refund rate = refunded cards ÷ paid cards.
- An order-level amount is shared across its items by item amount less refunds (by original amount if all was refunded, and on the website, where a refund has its own row). An item's amount is what the buyer paid for it where the channel says, as Lazada does, so a voucher on one item counts for that item's plan; otherwise its price. The last item with an amount takes the rounding difference, so the parts always add up and a free gift gets nothing.
- Rows containing estimated orders are marked.

## 11. External integrations

Real client code is written from the official documents, with the base URL in configuration. By default it points at `fake-server/`, one small process imitating all three, because reviewers have no accounts.

```ts
interface ProviderGateway {
  listProducts(): Promise<ProviderProductData[]>;
  createOrder(input: CreateOrderInput): Promise<
    | { kind: 'accepted'; providerOrderNo: string }
    | { kind: 'rejected'; code: string }
    | { kind: 'unknown'; reason: string }
  >;
  findOrder(channelOrderNo: string): Promise<FoundOrder | null>;
  terminate(providerOrderNo: string, iccid: string): Promise<'done' | 'unsupported' | 'not-allowed'>;
}

interface MarketplaceAdapter { // Shopee and Lazada
  isConnected(shop: Shop): Promise<boolean>; // false until its seller authorizes us
  listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]>;
  fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null>;
  fetchRefunds(shop: Shop, externalOrderId: string): Promise<ChannelRefund[]>;
  fetchSettlement(shop: Shop, externalOrderId: string): Promise<ChannelSettlement | null>;
  pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void>;
  pushStock(shop: Shop, listing: Listing, variation: { sku: string; externalSkuId: string | null }, inStock: boolean): Promise<void>;
  sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void>; // stub
  markShipped(shop: Shop, externalOrderId: string): Promise<void>; // stub
}
```

**Provider.** Five of its twelve endpoints: token, product list, create order, find orders, terminate; and all three webhook types. The token is cached in memory and renewed on `2003` or `2004`.

**Provider signature.** Flatten with dot paths, skip `sign` and null or empty values (`0` and `false` stay), build `key + value`, sort by ASCII, then `md5(secret + joined + secret)`. The document leaves arrays open. We use the index as a key (`data.data.0.iccid`), because it extends the dot-path rule and keeps every value distinct. Check the signature **before** zod, since zod drops fields it does not know.

| Must reply | Provider | Shopee | Lazada |
|---|---|---|---|
| Within | 10 s | – | 500 ms |
| With | HTTP 200, `{"code":"0000","msg":"success"}` | 2xx, empty body | HTTP 200 |

## 12. Security and personal data

- **Shop tokens** are encrypted with AES-256-GCM (`node:crypto`). The key comes from an environment variable, and `keyVersion` allows rotation. Production should use a KMS. Lazada requires encryption at rest.
- **Token refresh** runs under a lock on the credential row, checks again after getting it, and uses a 30-second transaction with a 10-second HTTP timeout. If the platform refuses it, the shop becomes `NEEDS_REAUTH`; if the platform cannot be reached, it is tried again later.
- **Buyer details** live in `OrderBuyerPii`, encrypted, and are deleted 90 days after the order was placed, as first saved. Both platforms set 90 days as the maximum. An order reported again after that does not bring them back, and a website order refused for different content keeps none of its own. Region and repeat-buyer flags stay, since they identify nobody. A buyer's orders in a shop are ordered by when they were paid: the first is a new buyer's, and every other a repeat; an earlier order that arrives later changes the later ones.
- **Admin pages** have one account with its password in an environment variable, and a signed, HTTP-only, same-site cookie.
- **Website API** needs a key known only to the website's server. The buyer's order page uses a random token, not the order number.
- **Logs** contain ids only: no tokens, buyer details or QR codes.

## 13. API and admin pages

| Endpoint | For |
|---|---|
| `GET /website/listings` | Website: listings, options, prices |
| `POST /website/orders` | Website: a paid order; returns the order page address |
| `GET /orders/:pageToken` | Buyer: status and QR codes |
| `POST /orders/:pageToken/refunds` | Buyer: ask to refund chosen cards |
| `DELETE /orders/:pageToken/refunds/:id` | Buyer: withdraw a request |
| `POST /webhooks/{provider,shopee,lazada}` | Incoming events |
| `/admin/*` | Admin pages |

| Page | What an admin does there |
|---|---|
| **Orders** | See cards, status and profit with each amount's source; resend a card |
| **Refunds** | Decide website refunds, confirm the card, record the Provider Refund |
| **To-do** | Everything that needs a person |
| **Listings** | Set prices, approve large changes, see target against published price |
| **Report** | Profit and refund rate |

The **to-do list** is worked out from the data, so an entry disappears once its cause is gone. Waiting buyers come first, then money at risk, then the rest.

| Entry | Action |
|---|---|
| Purchase failed, or its result stays unknown | Retry, change product, or refund |
| Unknown SKU, or the order changed after payment | Pick the product / review |
| Order partly delivered but not shipped | Resolve the blocking card |
| Refund waiting, or card to confirm | Website: decide. Platform: check usage here, then decide in its seller center. |
| Refunded card in use and cannot be terminated | Contact the provider |
| Extra eSIM bought, or Provider Refund outstanding | Ask the provider, record the amount |
| Large price change, 7× pause, push error, price below cost | Approve or correct |
| Event keeps failing, shop needs authorisation, polling stopped | Fix the connection |

## 14. Tests

Vitest and supertest on a real PostgreSQL database, `esim_test`. The setup refuses to run unless the database name ends in `_test`. Test files run one after another, the background loop is off, and tests call `runOnce()` themselves. Time comes from an injected `Clock`.

| Layer | What |
|---|---|
| Pure logic | Grouping, prices, allocation, signature |
| Clients | Against `fake-server/` |
| Business flows | Against an in-memory provider and marketplace that tests can script |

After every business flow, `assertInvariants()` checks: eSIMs the fake provider sold = cost rows; each ICCID belongs to one card; no held or stopped card's QR code appears in any response.

The fake provider must be able to misbehave: webhook before the create response, accept then time out, same key answering 4010 after a timeout, success after failure, repeats, and silence. It calculates signatures with its own code.

**Write these first:**

1. Accepted then timed out, same key again → one eSIM. Variant: the retry gets 4010 → still no new key.
2. Admin double-clicks retry; two workers take one job → one eSIM.
3. Webhook before the create response, then three repeats → one eSIM, one cost, one delivery.
4. Attempt 1 fails, 2 succeeds, 1 succeeds late → two costs, one delivery, one to-do entry.
5. Refund approved while buying, then the eSIM arrives → cost recorded, not delivered.
6. Refund requested while buying, then 5044 → no purchase however much time passes.
7. Delivery against refund request, both orders of getting the lock.
8. Push and poll at once; unpaid then paid; an old "paid" message after cancellation.
9. Two variations and an unknown SKU in one order → right products, unknown not bought.
10. Three refund cases × three channels, checking every ledger row and not only the total. The case "0.00" would also pass if nothing were recorded.
11. Refund 1 of 3: approved before the card is confirmed, another card picked, same card twice → the other two still work and the order ships.
12. Already in use at approval → terminated; `6001` → to-do entry.
13. Partial settlement, refund after settlement, Provider Refund empty / 0 / corrected.
14. Signature: the vectors below, an extra unknown field, one changed character, HTTP 200.
15. Allocation sums, 7.00× passes and one sen more fails, awkward exchange rates, and a failed page during sync that must not empty the stock.

Signature vectors, with the secret `test-secret`. They were computed independently, since the document's own sample is only the MD5 of `123456`.

| Body | MD5 |
|---|---|
| `{foo:1, bar:2, foo_bar:3, foobar:4}` | `5791bdcda95c1a107c6bb9460ba976b2` |
| `{foo:"z", foobar:"1"}` (catches sorting by key alone) | `a4f98f3e25367ada33d60cea08af8963` |

## 15. Build order

Each stage ends with its tests passing. From stage 3 on, the work can be handed in.

1. **Foundation.** Project, database, seed, grouping in TypeScript; README sections on grouping and database.
2. **Orders.** Prices, website intake, buying, delivery.
3. **Refunds and money.** Refunds, profit, report, and one command that runs order → buy → deliver → three refunds → profit.
4. **Admin pages.** Orders, refunds and to-do first; then listings and report. Buyer order page.
5. **Platforms.** Shopee and Lazada clients, `fake-server/`, shop tokens; finish the README.

Until stage 5, Shopee and Lazada orders run through an in-memory `MarketplaceAdapter`.

Seed data: four shops (website, two Shopee, one Lazada). The 36 Shopee listings are per shop.

## 16. Assumptions and open facts

**Assumptions**, to be repeated in the README:

- Exchange rate 4.00 for prices and costs. Fee rates are placeholders: Shopee 18%, Lazada 8%, website 3%. Real rates vary by category.
- The website calls us only after payment. Paying a website buyer back happens outside this system.
- The website's gateway fee is not returned on a refund; platform fees are.
- All 570 products are sold. The assignment allows dropping some, but none breaks a limit.

**To confirm while building stage 5:**

- Exact Shopee and Lazada endpoint and field names, against their current documents.
- Whether Lazada returns one order row per unit. The design works either way.
- Whether Shopee cancels eSIM orders that are not marked shipped in time.
- What marks a Lazada order as fully settled.

**Left for later:** replacing a faulty eSIM, several admin accounts, KMS, a real chat integration, creating listings through the API.
