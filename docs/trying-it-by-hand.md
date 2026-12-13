# Trying it by hand

Once the system runs, as the [README](../README.md#start) says, these are the ways to watch it work.

## The buyer's order page

`POST /website/orders` answers with the address of the buyer's order page. Opened in a browser, it shows each eSIM with its QR code and activation code once it is ready, and a way to ask for a refund or take one back. The token in it is the only key to the order, so the page is never cached, indexed or passed on as a referrer; a wrong token gets the same page, which says the order cannot be found. Only a caller that asks for JSON (`Accept: application/json`) gets the order from the same address: a link preview gets the page.

## The admin pages

Open `http://localhost:3100/admin` and log in with `ADMIN_PASSWORD` from `.env`.

- **To-do**: everything that needs a person, with a button to deal with it. It is worked out from the data each time, so an entry is gone once its cause is. Waiting buyers come first, then money at risk, then the rest.
- **Orders**: each eSIM's status, and the profit with where every amount comes from. A delivered eSIM can be sent again, and a failed one bought again or as another product.
- **Refunds**: decide website refunds, say which eSIM a Shopee or Lazada refund was for, and follow the provider's money back.
- **Listings**: every option's target price next to the one buyers see. Set a price or go back to the default one, and approve large price changes one by one or many at once.
- **Report**: profit and refund rate by channel, destination and type, for any range of days from 2000 to 2099.

There is one admin. The session is a signed cookie that lasts 12 hours, and that neither scripts nor other sites can use. QR codes and buyers' details appear on no admin page.

To see the demo's orders there, run `npm run demo`, change `esim` to `esim_demo` at the end of `DATABASE_URL` in `.env`, and start the system again.

## Refunds and the provider, by hand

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

## The demo

To see the whole system work, run the demo. It takes orders from all three channels through buying, delivery, three kinds of refund, profit and the report, in a database of its own (`esim_demo`), which it empties first. It needs only the first three steps of the [README's Start](../README.md#start), and can be run again at any time.

```sh
npm run demo
```
