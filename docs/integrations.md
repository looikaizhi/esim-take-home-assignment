# Integrations

How the system works with the eSIM provider, Shopee and Lazada. Starting it is in the [README](../README.md#start).

The system buys each eSIM from the provider at `PROVIDER_BASE_URL`, which by default is the fake provider: a small process in [fake-server/](../fake-server/) that imitates [the provider's API](provider-api.md), because there is no real account to try it with. It sells, then sends its webhook a second later to `POST /webhooks/provider`, signed with `PROVIDER_SECRET`; the order page then shows the QR code. Its signature code is its own, not the system's. Tests also make it misbehave: answer late, notify before answering, refuse a retried key with 4010, fail and then succeed, notify three times, or never notify.

Shopee and Lazada orders arrive by push and by a poll every 10 minutes. Pushes make an order fast, and polling makes sure none is missed: no push is guaranteed, Lazada gives up after 12 retries, and both platforms stop pushing for a shop whose authorization has ended. Either way the order is read afresh, so a late or repeated push cannot apply old data, and it is bought once paid. Each card is sent in the platform chat as soon as it is issued, and the order is marked shipped once nothing is left to send. Both run through their real clients, below.

Prices are the provider's cost × `PRICE_MARKUP` × `USD_TO_MYR` unless an admin sets one, and are published one listing at a time. A cost change that moves a price by more than 20% waits for an admin, a listing whose prices would break Shopee's 7× stops publishing, and a price that falls below cost after the channel's fee (`FEE_RATE_*`) is flagged, the one buyers still see as well as a new one not published yet. A push that fails, or whose answer is lost, is sent again; prices and stock keep their failures apart. A product the provider stops selling goes out of stock everywhere, its listing kept. The product list is read once a day, every page before anything changes; a list that repeats a product changes nothing.

## The provider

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

## Shopee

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

## Lazada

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
