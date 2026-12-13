# eSIM product and order system

Sells one provider's 570 eSIMs on our website, Shopee MY and Lazada MY. The design is in [docs/design.md](docs/design.md).

[Start](#start) · [The provider](#the-provider) · [Shopee](#shopee) · [Lazada](#lazada) · [The admin pages](#the-admin-pages) · [The demo](#the-demo) · [Refunds and profit](#refunds-and-profit) · [The report](#the-report-and-why-this-one) · [Test](#test) · [Listing grouping](#listing-grouping) · [Database](#database) · [Tools](#tools-and-why) · [Assumptions](#assumptions) · [Next](#with-more-time)

## Start

For a guided browser walkthrough, run `npm run showcase` after installing dependencies, configuring `.env` and starting PostgreSQL. Open [Demo Hub](http://127.0.0.1:3150/studio/) and select **Start full demo**. The storefront, admin and provider use a separate local database. See [Interactive demo](docs/interactive-demo.md) for the five individual scenarios and direct links.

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

Opened in a browser, that address is the buyer's order page: each eSIM with its QR code and activation code once it is ready, and a way to ask for a refund or take one back. The token in it is the only key to the order, so the page is never cached, indexed or passed on as a referrer; a wrong token gets the same page, which says the order cannot be found. Only a caller that asks for JSON (`Accept: application/json`) gets the order from the same address: a link preview gets the page.

The system buys each eSIM from the provider at `PROVIDER_BASE_URL`, which by default is the fake provider: a small process in [fake-server/](fake-server/) that imitates [the provider's API](docs/provider-api.md), because there is no real account to try it with. It sells, then sends its webhook a second later to `POST /webhooks/provider`, signed with `PROVIDER_SECRET`; the order page then shows the QR code. Its signature code is its own, not the system's. Tests also make it misbehave: answer late, notify before answering, refuse a retried key with 4010, fail and then succeed, notify three times, or never notify.

Shopee and Lazada orders arrive by push and by a poll every 10 minutes. Pushes make an order fast, and polling makes sure none is missed: no push is guaranteed, Lazada gives up after 12 retries, and both platforms stop pushing for a shop whose authorization has ended. Either way the order is read afresh, so a late or repeated push cannot apply old data, and it is bought once paid. Each card is sent in the platform chat as soon as it is issued, and the order is marked shipped once nothing is left to send. Both run through their real clients, below.

Prices are the provider's cost × `PRICE_MARKUP` × `USD_TO_MYR` unless an admin sets one, and are published one listing at a time. A cost change that moves a price by more than 20% waits for an admin, a listing whose prices would break Shopee's 7× stops publishing, and a price that falls below cost after the channel's fee (`FEE_RATE_*`) is flagged, the one buyers still see as well as a new one not published yet. A push that fails, or whose answer is lost, is sent again; prices and stock keep their failures apart. A product the provider stops selling goes out of stock everywhere, its listing kept. The product list is read once a day, every page before anything changes; a list that repeats a product changes nothing.

Buyers' details are encrypted with `ENCRYPTION_KEY` and deleted 90 days after the order was placed; their region, and whether they bought from the shop before, stay. Logs carry ids only.

`npm run seed` can be run again at any time. It adds what is missing and leaves everything else as it is, and it rewrites [docs/listing-grouping.md](docs/listing-grouping.md).

PostgreSQL uses port 5433. If that is taken, change it in `docker-compose.yml` and in both addresses in `.env`.

### The provider

The client uses five of the provider's twelve endpoints, and all three of its webhooks:

| Endpoint | Used for |
|---|---|
| `oauth/token` | A token, kept in memory and fetched again when a call answers `2003` or `2004` |
| `products/list` | The daily read of the catalogue, every page |
| `order/create` | Buying one eSIM, with an idempotency key saved before the call and sent again after an unknown answer |
| `order/orders` | Looking up a purchase whose answer never came, and checking refunded cards once a day |
| `order/terminate` | Ending a refunded card that is in use |
| Webhooks 1, 4, 5 | The purchase's result; the eSIM installed; the plan in use, used up or ended |

The rest are not needed:

| Endpoint | Why not |
|---|---|
| `oauth/refreshToken` | Fetching a new token does the same, with one code path. |
| `products/detail` | `products/list` gives every field, and the catalogue is read whole. |
| `card` | Whether a card can be ended is learnt from `order/terminate` itself (`6001`), when it matters. |
| `order/list` | Every purchase is looked up by our own number, with `order/orders`. |
| `order/usage`, `iccid/profile` | Whether an eSIM was installed or used comes from webhooks 4 and 5 and `order/orders`. How much data it used does not decide a refund: the admin enters the amount. |
| `account/balance` | Useful for a warning before the balance runs out; left for later. |

**Signatures with arrays.** The provider's document flattens nested objects with dot paths and leaves arrays open. The system uses each element's index as one more key (`data.data.0.iccid`): it extends the dot-path rule in the same spirit, and keeps every value under a distinct key, so two arrays with the same values in a different order sign differently.

### Shopee

The client is written from Shopee Open Platform v2's documents, read on open.shopee.com in December 2026. `SHOPEE_BASE_URL` points at the fake Shopee that `npm run fake-server` starts; with the real `https://partner.shopeemobile.com`, the App's partner id and key, and `PUBLIC_URL` set to where Shopee can reach the system, it is the same code.

To connect a shop, open the to-do list in the admin pages, press **Authorize…** on the shop, and pick it at Shopee: the fake shows its two shops. Shopee sends the browser back with a code, which the system exchanges for the shop's tokens, and within a minute it publishes the shop's prices. In the fake, a buyer can then order (before the prices arrive, the fake sells at RM 0):

```sh
curl -X POST http://127.0.0.1:3300/fake/orders -H "content-type: application/json" \
  -d '{"shop_id":100001,"sku":"SP1-CN-DAY-1GB-03D","quantity":1}'
```

| | How |
|---|---|
| Orders | A push (code 3) says that an order changed; every 10 minutes `get_order_list` by `update_time`, and `get_return_list`, list what changed meanwhile. Either way `get_order_detail` reads it afresh. Each line is one model of one item, so two options of one listing are two lines. |
| Refunds | `get_return_list`, which lists by time only, read from the order's time on, 15 days at a time. `ACCEPTED` refunds the buyer; `CANCELLED` and `CLOSED` end the return without a refund; anything else is still being decided. |
| Money | `get_escrow_detail`: its `escrow_amount`, final once the order is `COMPLETED`, when Shopee releases it. |
| Prices and stock | `update_price` and `update_stock`, a listing at a time. The seller creates each listing in Seller Centre with our listing code as its parent SKU and our SKUs as its options'; `search_item` and `get_model_list` find them, and their ids are kept. |
| Chat and shipping | Stubs, as agreed: they log ids only. |
| Signatures | HMAC-SHA256 with the partner key: of partner id, path and timestamp, plus access token and shop id for a shop's call; of `PUBLIC_URL/webhooks/shopee`, `\|` and the raw body for a push, which is checked before anything else and answered with 204 and no body. |
| Tokens | Encrypted with `ENCRYPTION_KEY`. An access token lasts 4 hours and is refreshed 5 minutes before; a refresh token works once, so a refresh holds a lock on the shop's credential row, and two processes refresh once between them. A refused refresh marks the shop as needing authorization: nothing is read or sent for it, and it is on the to-do list. So is an authorization that ends within 7 days; Shopee's last a year at most. |

Answers to the open questions of the design:

- **Endpoint and field names** are as above, checked against the documents.
- **Does Shopee cancel an eSIM order not marked shipped in time?** Yes: every order has a `ship_by_date`, and "Seller did not Ship" and "Auto Cancel" are among its cancellation reasons. Marking an order shipped is a stub here, so a real integration must ship each order before that date.

Not checked, and to confirm with a real account:

- `get_return_list`'s first page: the document says both that `page_no` defaults to 0 and that its example is 1. The client starts at 1.
- What `CLOSED` means for a return. The document lists the status without saying; the client reads it as ended without a refund.
- Whether Shopee signs the request with which the Console checks the push address. The system refuses an unsigned push.
- An order in `IN_CANCEL`, while the buyer's request to cancel is open, counts as paid: its eSIMs are bought, and refunded if Shopee cancels it.

### Lazada

The client is written from Lazada Open Platform's documents, read on open.lazada.com in December 2026. `LAZADA_BASE_URL` and `LAZADA_AUTH_URL` point at the fake Lazada that `npm run fake-server` starts; with the real `https://api.lazada.com.my/rest` and `https://auth.lazada.com`, the App's key and secret, and `PUBLIC_URL/webhooks/lazada` as the push address in the App Console, it is the same code.

A shop is connected as on Shopee: **Authorize…** on the to-do list, log in as its seller at Lazada (the fake shows its seller), and back. Lazada names the shop only in the tokens it gives, so a shop authorized as another Lazada shop is refused, and those tokens are not kept. Once the prices are published, a minute later, a buyer can order in the fake:

```sh
curl -X POST http://127.0.0.1:3400/fake/orders -H "content-type: application/json" \
  -d '{"seller_id":"200001","sku":"LZ1-CN-DAY-1GB-03D","quantity":1}'
```

| | How |
|---|---|
| Orders | A push (message type 0 for an order, 10 for a reverse order) says that an order changed: it is stored and answered with 200 at once, as Lazada wants within 500 ms, and the order is read in the background. Every 10 minutes `GetOrders` by update time and `GetReverseOrdersForSeller` by modified time list what changed meanwhile. Either way `GetOrder` and `GetOrderItems` read it afresh. Lazada lists one order item for each unit bought, so each line is one card. |
| Refunds | `GetReverseOrdersForSeller` of the order. Each reverse order line is a request about one order item, which is one card. `CANCEL_SUCCESS`, `REFUND_PENDING`, `REFUND_SUCCESS` and the like refund the buyer; `REQUEST_REJECT`, `REFUND_REJECTED`, `RTM_CANCELED` and the like end the request without a refund; an item whose status is `returned` or `canceled` is refunded whatever its lines say, and with none: Lazada makes no reverse order for a cancellation before shipping. Lazada's documents disagree on that, and its item statuses and lines are read apart, so they can come in any order: an item Lazada refunded is one refund, `item-` and its order item id, which takes on the first request not refused, with its card. Lines refused stay as they are. |
| Money | `QueryTransactionDetails` of the order, less than 180 days at a time. Every transaction is a row of the ledger, kept by its `transaction_number`. |
| Prices and stock | `UpdatePriceQuantity`, at most 50 SKUs a call; Lazada sets no limit on a product's price range, so a listing sent in two calls breaks none. The seller creates each listing in Seller Center as one product, with our SKUs as its seller SKUs; `GetProducts` finds them, and their ids are kept. |
| Chat and shipping | Stubs, as agreed: they log ids only. |
| Signatures | HMAC-SHA256 with the app secret: of the API path and every parameter's name and value, sorted, in upper-case hex, which gives the result of Lazada's own example; of the app key and the raw body for a push, which is checked before anything else. |
| Tokens | Kept and refreshed by the same code as Shopee's: encrypted, refreshed 5 minutes before the access token ends, under a lock on the shop's credential row. A refresh does not extend the refresh token (50 days in Lazada's example), so when it ends the seller must authorize us again: the shop is on the to-do list 7 days before. |

Answers to the open questions of the design:

- **Endpoint and field names** are as above, checked against the documents.
- **Does Lazada return one order row per unit?** Yes. `GetOrderItems` has no quantity: each unit is an order item with its own id, status and price, and Lazada cancels and refunds by order item.
- **What marks a Lazada order as fully settled?** Lazada has no such mark. The system takes an order as settled once every item is in a final status (`delivered`, `canceled`, `returned`, `failed` or `lost`) and every transaction of it has been paid out (`paid_status`), or once every item was cancelled. Like Shopee's, its money is read again for 30 days after a refund, and once after them. Lazada's finance dates are read by Malaysian date, each once, in parts of at most 180. An eSIM order reaches `delivered` only once the system tells Lazada it is delivered (`DeliverDigital`), which is a stub here like marking it shipped: until that is written, a real order is never taken as settled, and its profit stays estimated.

Not checked, and to confirm with a real account:

- The statuses `GetReverseOrdersForSeller` gives. Its documents name `REQUEST_INITIATE`, `REQUEST_REJECT`, `REQUEST_CANCEL` and `CANCEL_SUCCESS`, and the push documents others (`RTM_INIT`, `REFUND_SUCCESS` and so on); the client knows both. A return to the seller has no status for its refund, so the item's `returned` says it.
- `paid_status`: documented as Yes or No, with "Not paid" in the example. "Yes" and "Paid" count as paid out.
- `GetReverseOrdersForSeller`'s largest page: not documented, so the client asks for its default of 10.
- The error `UpdatePriceQuantity` gives for a product the seller deleted: not documented. After any refusal the client finds the product again by SKU before the next try.
- `payment_time`, "in milliseconds local time": read as a moment. Without one, an order past `unpaid` counts as paid when it was placed.
- Sellers who authorize through a subscription in Lazada's Service Market: Lazada says their refresh token cannot be used, and their access token lasts as long as the subscription. Their refresh is refused, and the shop shows as needing authorization.

### The admin pages

Open `http://localhost:3100/admin` and log in with `ADMIN_PASSWORD` from `.env`.

- **To-do**: everything that needs a person, with a button to deal with it. It is worked out from the data each time, so an entry is gone once its cause is. Waiting buyers come first, then money at risk, then the rest.
- **Orders**: each eSIM's status, and the profit with where every amount comes from. A delivered eSIM can be sent again, and a failed one bought again or as another product.
- **Refunds**: decide website refunds, say which eSIM a Shopee or Lazada refund was for, and follow the provider's money back.
- **Listings**: every option's target price next to the one buyers see. Set a price or go back to the default one, and approve large price changes one by one or many at once.
- **Report**: profit and refund rate by channel, destination and type, for any range of days from 2000 to 2099.

There is one admin. The session is a signed cookie that lasts 12 hours, and that neither scripts nor other sites can use. QR codes and buyers' details appear on no admin page.

To see the demo's orders there, run `npm run demo`, change `esim` to `esim_demo` at the end of `DATABASE_URL` in `.env`, and start the system again.

### Refunds and the provider, by hand

The fakes take what a buyer, a platform or the provider would do under `/fake/`, which is none of theirs. Each change is pushed to the system as the platform would push it, and the system reads it with its real client. A request that makes no sense is answered 400, saying why. A website buyer asks for a refund on their order page. The admin pages show each order's id at its platform and each eSIM's ICCID.

An order can hold several options, at a price of its own until the system has published its prices:

```sh
curl -X POST http://127.0.0.1:3300/fake/orders -H "content-type: application/json" \
  -d '{"shop_id":100001,"lines":[{"sku":"SP1-CN-DAY-1GB-03D","quantity":2,"price":14.88},{"sku":"SP1-CN-DAY-1GB-04D","quantity":1,"price":17.28}]}'
```

| | Shopee, port 3300, with `shop_id` | Lazada, port 3400, with `seller_id` when it has more than one |
|---|---|---|
| A buyer orders | `POST /fake/orders`: `sku`, `quantity` and `price`, or `lines` of them | The same; the answer lists the `order_item_ids`, one for each card |
| A buyer asks for a refund, and the platform decides | `POST /fake/orders/{order_sn}/returns`: `sku` (unless the order has one option), `quantity` (1 unless said), `refund_amount`, `status` `REQUESTED` (unless said), `ACCEPTED`, `CANCELLED` or `CLOSED`. Send its `return_sn` again with another status to decide it | `POST /fake/orders/{order_id}/reverses`: `order_item_id` (unless the order has one), `request_type` `ONLY_REFUND` (unless said), `RETURN` or `CANCEL`, `status` such as `REFUND_INIT` (unless said), `REFUND_SUCCESS`, `REFUND_REJECTED` or `CANCEL_SUCCESS`, `refund_amount`. Send its `reverse_order_id` again to change it |
| The platform cancels, or the buyer returns | `POST /fake/orders/{order_sn}/cancel` | `POST /fake/orders/{order_id}/items`: `status` `canceled` or `returned`, and the `order_item_ids` (all unless said) |
| The platform pays | `POST /fake/orders/{order_sn}/complete`: `escrow` | `POST /fake/orders/{order_id}/items` with `status` `delivered`, and `POST /fake/orders/{order_id}/transactions`: `fee_name`, `amount` |

A platform says how many eSIMs a refund is for, not which: when an order has more than one that could be meant, the refund waits on the to-do list for an admin to say which, and none is stopped until then.

The system reads the platforms' money when it starts and once a day after: start it again to see a settlement now.

The fake provider, on port 3200:

| | |
|---|---|
| What it sold, with ICCIDs and without the codes | `GET /fake/esims` |
| A buyer starts using an eSIM, or uses it up | `POST /fake/esims/{iccid}/status`: `status` `INUSE` or `USED` |
| The next purchases go wrong, one each | `POST /fake/next-purchases`: `misbehave`, a list of `accept-then-time-out` (sold, the answer too late: the system asks again with the same key), `time-out-then-4010`, `notify-first`, `fail-then-succeed`, `notify-three-times`, `never-notify`, `low-balance`, `no-card`, `not-on-sale` (refused, nothing sold) or `{"httpStatus":500}` |

For example, a refund of a used eSIM on Shopee. Order one eSIM, wait for its QR code, find its ICCID, mark it in use, and accept a return:

```sh
curl -X POST http://127.0.0.1:3300/fake/orders -H "content-type: application/json" \
  -d '{"shop_id":100001,"sku":"SP1-CN-DAY-1GB-03D","price":14.88}'
curl http://127.0.0.1:3200/fake/esims
curl -X POST http://127.0.0.1:3200/fake/esims/{iccid}/status -H "content-type: application/json" -d '{"status":"INUSE"}'
curl -X POST http://127.0.0.1:3300/fake/orders/{order_sn}/returns -H "content-type: application/json" \
  -d '{"shop_id":100001,"status":"ACCEPTED"}'
```

The refund is approved at once, and as the eSIM is in use the system ends it at the provider. The to-do list then says that the provider owes us for it, with the amount to ask back; until the provider has ended it, the list says too that a refunded eSIM is in use.

### The demo

To see the whole system work, run the demo. It takes orders from all three channels through buying, delivery, three kinds of refund, profit and the report, in a database of its own (`esim_demo`), which it empties first. It needs only the first three steps above, and can be run again at any time.

```sh
npm run demo
```

## Refunds and profit

### Refunds

**A refund stops that card's service, and only that card's.** While it waits for a decision the card is held: not bought, not delivered, its QR code hidden. Rejected or taken back, the card goes on as before. Approved, it stops for good:

| The card was | When the refund is approved | What the eSIM costs us |
|---|---|---|
| Not bought yet | Never bought | Nothing |
| Being bought | Too late to stop: if an eSIM comes, it is never delivered | Its cost, unless the provider returns it |
| Bought or delivered | Hidden for good | Its cost, unless the provider returns it |

- **Website.** The buyer picks the cards on their order page (`POST /orders/<token>/refunds` with `{"requestId":"R1","cards":["<card id>"]}`) and can take the request back (`DELETE /orders/<token>/refunds/<id>`). An admin decides. An unused card is refunded in full; for a used one, or one the provider cannot tell about, the admin enters the amount, never more than was paid for that card.
- **Shopee and Lazada.** Refunds are decided in their seller centers, and we follow. A platform says how many cards are refunded, not which, so for "1 of 3" the system holds the card that costs us least (not bought, then not delivered, then not used) until an admin confirms that one or picks another. Until then nothing is stopped for good. With nothing to choose, it confirms by itself. The platform's refund total is shared out over the cards, to the sen.
- **An order the platform cancels** is refunded in full: every card not refunded yet, and every request still open; the buyer keeps nothing of it, whatever a refund approved before said. One paid and cancelled before we first read it is a sale refunded in full too, which the report counts; one to be paid on delivery was never paid. Such orders saved before this rule came in were saved as never paid, and stay so.
- **An item Lazada cancels alone is never bought.** Its order and its refunds are saved together; while its refunds cannot be read, a new order with such an item waits, and is read again. An item cancelled after its order was saved, while its refunds cannot be read, can still be bought, as when a refund comes too late; its refund follows once they can.
- **Refunded cards are checked every day.** A buyer who saved the QR code could still use it, so a card found in use is ended at the provider; some types cannot be, and those are left for an admin.
- **Two amounts are recorded apart:** what the buyer got back (Buyer Refund, MYR) and what the provider credits us (Provider Refund, USD, at the rate of the original cost). A Provider Refund not recorded yet is listed as awaited, which is not the same as 0.

### Profit

**An order's profit is the sum of its ledger,** `FinanceEntry`: one row for every amount in or out, each with its source, currency and rate, and a unique reference, so that nothing counts twice. A corrected amount updates its own row.

| Money | Where it comes from |
|---|---|
| Shopee, Lazada | What the platform says it paid us, after its fees and refunds. Read once a day until it has reported all of it, and for 30 days after a refund, since a platform then corrects its figures. Figures that may not count the refund yet, the same as the last ones read or more than the buyer kept, do not settle the order. |
| Website | What the buyer paid, less the gateway's fee and the Buyer Refunds. |
| Every eSIM bought | Its cost, recorded the moment it arrives, whatever happens to the card. |
| Provider Refund | What an admin records. |

**Everything is in MYR.** An eSIM's cost is its net price in USD × `USD_TO_MYR`, and both are saved with the purchase, so a later change of rate does not rewrite past profit. A Provider Refund, in USD, is converted at the rate of the cost it returns. The rate is fixed configuration, 4.00, as the assignment sets it.

Until the platform has reported all of its money, or while a card is still to be bought, the profit is shown as **estimated**: what the buyer paid and did not get back, less the channel's fee (`FEE_RATE_*`) and the cards' cost, plus Provider Refunds. An estimate is never stored.

The three kinds of refund on each channel, for a card that sells at RM 60 and costs USD 10 × 4.00 = RM 40. Shopee's fee is RM 6 and Lazada's RM 4.80, both returned with a refund; the website's gateway keeps its RM 1.80. Shopee's is a round 10% for the example, not the 18% configured for estimates: a settled order uses what Shopee reports.

| | Shopee | Lazada | Website |
|---|---|---|---|
| Refunded before use, the provider returns all | 0.00 | 0.00 | −1.80 |
| Refunded after use, the provider returns USD 3 | −28.00 | −28.00 | −29.80 |
| 1 of 3 cards refunded, the provider returns all for it | 28.00 | 30.40 | 34.60 |

### The report, and why this one

**Profit and refund rate by channel, destination and type of plan**, for any range of days from 2000 to 2099. The end of `npm run demo` shows one:

```text
Channel  Destination  Type       Cards  Refunded  Refund rate  Profit
Shopee   China        Day pass       3         1       33.33%    8.35  estimated
Shopee   Singapore    Day pass       3         1       33.33%    5.41
Shopee   Vietnam      Data plan      1         1      100.00%   -4.26
```

It answers the question a seller of eSIMs has every month: **what should we sell more of, reprice, or stop selling, and where?**

- **Profit, not sales.** The same plan at the same price earns differently on each channel, because their fees are so far apart (18%, 8% and 3% here). Sales alone would rank them wrongly.
- **The refund rate next to it.** For an eSIM refunded after use we may never get its cost back. A row can sell well and still lose money, and this shows why.
- **The same split as the listings.** Destination and type are how listings are grouped, so a bad row points at the listings to change. By SKU, 570 plans on 4 shops would be mostly rows of one sale; by day, it would say when, but not what to do.

How it counts: an order belongs to the day it was placed, Malaysian time, and a refund counts back to that day, so a past month can still change. The refund rate is refunded cards ÷ paid cards. Money that belongs to a whole order is shared out over its items, and the parts always add up to the order: on Shopee and Lazada by price less refunds, on the website by price, its refunds being counted on their own cards. On Lazada the price is what the buyer paid for that item, after its vouchers; the last item with a price takes the odd sen, never a free gift. So refunding one country's eSIM does not lower another's profit, as long as a platform returns its fee with a refund, which we assume. Rows that hold an estimate say so.

## Test

```sh
npm test
npm run typecheck
```

The tests need the first three steps above. They run the real system on a real PostgreSQL database, because row locks and unique constraints carry much of its correctness; only the time and the outside services are stand-ins. The tests of orders, refunds and money start from what reaches the system: a website order, a provider webhook, and for Shopee and Lazada either the platform's own pushes and answers, through the real client against the fake platform ([test/shopee.spec.ts](test/shopee.spec.ts), [test/lazada.spec.ts](test/lazada.spec.ts)), or, for what works the same on both, the order as their clients read it. They expect figures worked out by hand. The tests cover:

| | |
|---|---|
| **Never buying twice** | Orders sent twice or at once, lost and late answers, the same key refused after a timeout, double clicks, two workers, webhooks repeated or before the answer, a process killed while its purchase is unanswered |
| **Failures** | Each of the provider's refusals, retries with a new key, a success after a failure, an unknown result left to an admin |
| **Shopee** | From Shopee's own pushes and answers, through the real client against the fake Shopee: authorization, tokens refreshed once between two processes, orders, the three kinds of refund, cancellation, settlement, prices and stock |
| **Lazada** | The same from Lazada's: authorization, tokens, a line for each unit, the three kinds of reverse order, cancellation before shipping, settlement paid out in parts, prices and stock, and the signature of Lazada's own example |
| **Refunds** | Every state of a card, refund against purchase and delivery, a refund approved while its card is being sent, 1 of 3, cancellations, stale and repeated notices, cards used after a refund |
| **Money** | Every ledger row of the nine cases above, settlement in parts, refunds after settlement, rounding, the report |
| **Listings** | Each limit, the 7× to the sen, all 570 products exactly once per shop, prices and stock, two price changes at once |
| **The edges** | Signatures, encryption, logs without personal data, the admin's login, and no QR code of a held or refunded card on any page |

After each test of orders and refunds, these must hold:

- every eSIM the provider sold has exactly one cost row, and no eSIM is on two cards;
- no hidden QR code is shown;
- an unpaid order has no card, and every card of a paid, cancelled order has an approved refund or was never bought, with no purchase left to make;
- every message we received is done, still to be tried, or given up for an admin, and one an admin ignored stays so;
- a refund an admin must confirm a card for offers one.

One more test runs the demo, twice.

Four tests run two instances of the system side by side, which it does not do, and show what would go wrong: a card sent twice, an older settlement figure saved over a newer one, and two listing prices out of order. They are marked as expected to fail (`it.fails`), and the problems are listed under [With more time](#with-more-time).

The tests create their own database, `esim_test`, and empty it as they go, so they refuse to run on a database whose name does not end in `_test`. On Windows, start them from `D:\...` rather than `d:\...`: from a lower-case drive letter, Vitest loads nothing and reports a `SyntaxError`.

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
| **Shopee** | 1–3, 4–10, 11–30 days. Hong Kong & Macau sells every day from 1 to 30, so its 11–30 range would hold 60 options; it is split at 20. | 1–7, 8–30 days. China up to 10 days would reach 8.56×. | 1–9GB, 10–50GB |
| **Lazada** | One listing, 1–30 days. Hong Kong & Macau: 1–15, 16–30 days (90 options otherwise). | One listing | One listing |
| **Website** | One listing per destination and type, Unlimited included | | One listing |

- **Shopee shares its boundaries across destinations.** A buyer or a member of staff sees the same split in every country, and a range is split further only where it breaks a limit.
- **Lazada has no price limit,** so its listings are as large as the 60-option limit allows, which keeps sales and reviews together on fewer pages. Unlimited still gets its own listing: it is a different purchase, and it leaves at least 15 free options in every listing.
- **Titles say what is sold**, for example `China eSIM Daily 1/2/3GB · 4–10 Days`. Every description says that the eSIM must be activated within 60 days, and that its days count from the first connection.
- **Hong Kong & Macau.** 30 of its products have `Unlimited` in their code, but their name and allowance say 100GB a day. They are sold as 100GB a day.

### Built for change

- **A listing's code is made from its ranges** (`CN-DAY-1-3GB-04-10D`), and a SKU from its shop, product and option (`SP1-CN-DAY-3GB-07D`). Neither ever changes. The provider product behind a SKU can. A code keeps the range it was made for, while the title names the days actually sold: `CN-DAY-1-3GB-11-30D` is titled "12–30 Days", as China sells no 11-day plan.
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

## Tools, and why

| Choice | Why |
|---|---|
| TypeScript, NestJS | The assignment asks for JavaScript or TypeScript. Nest's modules give each area (orders, refunds, finance, each channel) its own boundary and its own wiring, and its testing module lets the tests swap the clock, the provider and the marketplaces for stand-ins. |
| PostgreSQL 17, in Docker | Row locks, unique constraints and exact decimals carry most of the correctness: one purchase per card, one refund per card, one ledger row per amount. One command starts it on any machine. |
| Prisma 7, with `@prisma/adapter-pg` | Required by the assignment. Its three packages are pinned to one version, 7.10.1, since npm's latest `prisma` is a release candidate. Row locks are taken with `SELECT … FOR UPDATE` through it. |
| zod | Checks everything that comes from outside (the provider, Shopee, Lazada, the website, the admin pages) after its signature, so the rest of the code only sees our own types. |
| Vitest, supertest | Tests run the real application over HTTP against a real database. |
| React, Vite, Ant Design | The admin pages are tables and forms, which Ant Design provides ready to use; Vite builds them into the same server. |
| `node:crypto` | Signatures and AES-256-GCM encryption, without another library. |

Everything runs in one Node process. Background work (buying, delivering, polling, settlement, checks) is a timer loop, and the database is its queue: every job reads what is due from the tables, so a restart loses nothing. At this volume a separate queue would add a moving part and no safety. The exception is small: the updates of each listing's prices and stock wait in memory for the one before to be answered, so that the platform takes them in order; one lost in a restart is sent by the next minute's job.

## Assumptions

- **The exchange rate is fixed at 4.00, and the channels' fees are placeholders:** Shopee 18%, Lazada 8% and the website's payment gateway 3% (`FEE_RATE_*`). Real fees vary by category and campaign. They only make the estimate before a platform reports its money, and flag a price below cost; the profit of a settled order uses the platform's own figures.
- **A platform returns its fee with a refund; the website's gateway does not.**
- **Our website calls us only after the buyer has paid**, and paying a website buyer back happens in its payment gateway, outside this system.
- **The seller creates each Shopee and Lazada listing in its Seller Centre** with our codes and SKUs; the system finds them by SKU, then sets their prices and stock. Creating listings through the APIs is left for later.
- **A QR code sent in a platform chat cannot be taken back.** If such a card is refunded, the system stops it at the provider when the provider allows it, and checks refunded cards daily; one it cannot stop goes to an admin. On the website, the QR code is simply hidden.
- **Sending the eSIM in the chat and marking an order shipped are stubs** on Shopee and Lazada, as agreed: they log ids only. So is Lazada's `DeliverDigital`, which a real Lazada order needs before it counts as settled.
- **All 570 products are sold.** The assignment allows dropping some, but none breaks a limit. Hong Kong & Macau's 30 "Unlimited" products are sold as the 100GB a day their name and allowance say.
- **The provider's arrays are signed with their index as a key**, as above.
- **A provider product code always means the same plan.** The provider's documents call `productCode` unique and unchangeable, so a listed option keeps its product: one whose destination, days or data changed under the same code would sell as before.
- What could not be checked without real accounts is listed under [Shopee](#shopee) and [Lazada](#lazada).

## With more time

- Send the eSIM in Shopee's and Lazada's chats, mark orders shipped, and tell Lazada an order is delivered, so that its orders settle.
- Create and update listings through the platforms' APIs, instead of in their Seller Centres.
- Confirm the unchecked points above with a sandbox account on each platform and the provider.
- Read the real fee of each order from the platform before settlement, and take a daily exchange rate.
- Replace a faulty eSIM, warn before the provider balance runs out (`account/balance`), and keep the encryption key in a KMS.
- Several admin accounts with their own roles, and a record of who did what.
- Run several processes. Five things assume one, and each would need a database lock or check first: two processes could send the same card in the chat, save an older settlement figure over a newer one, send a listing's prices out of order, both mark an order shipped, and each count failed admin logins on its own.
- Close the gaps left in one process. A first settlement reading from before a refund no larger than the platform's fee still settles the order, off by at most that refund unless the figures change within 30 days. A price update that timed out, if the platform applies it after a later one succeeded, goes unnoticed, as prices are not read back.

## Where things are

| Path | What it is |
|---|---|
| `docs/design.md` | The design, and why it is what it is |
| `docs/listing-grouping.md` | Every listing, option and price, written by `npm run seed` |
| `docs/provider-api.md`, `data/provider-products.json` | The assignment's provider API and catalogue, unchanged |
| `admin-ui/` | The admin pages, in React |
| `demo/` | `npm run demo` |
| `fake-server/` | The fake eSIM provider, Shopee and Lazada |
| `prisma/` | Database schema, migrations, seed |
| `src/` | The system |
| `test/` | Tests |
