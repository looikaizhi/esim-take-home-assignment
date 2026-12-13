# Refunds, profit and the report

The [README](../README.md#refunds-and-profit) sums these up; here is all of it.

## Refunds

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

## Profit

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

## The report, and why this one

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
