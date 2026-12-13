# Listing grouping: choices

The grouping and its rules are in the [README](../README.md#listing-grouping), and every listing in [listing-grouping.md](listing-grouping.md). This is how the grouping stays stable, what else was considered, and where the limits come from.

## Built for change

- **A listing's code is made from its ranges** (`CN-DAY-1-3GB-04-10D`), and a SKU from its shop, product and option (`SP1-CN-DAY-3GB-07D`). Neither ever changes. The provider product behind a SKU can. A code keeps the range it was made for, while the title names the days actually sold: `CN-DAY-1-3GB-11-30D` is titled "12–30 Days", as China sells no 11-day plan.
- **A new product inside a range** becomes one more option on its listing. Nothing else changes, not even the title.
- **A product outside every range** stops `npm run seed`, naming the product. Adding a range for it creates a new listing; the old listings stay as they are. Published listings are never split, merged or regrouped.
- **Limits are configuration** per channel. A listing that would break one stops the command, naming the listing, the limit and the prices, and nothing is saved in any shop.

## Considered and not adopted

| Alternative | Why not |
|---|---|
| Fewest listings, searched per destination | Every destination gets different boundaries (China 1–4 / 5–15 / 20–30, for example), so buyers and staff see a different split in every country. |
| Shopee ranges aligned to weeks: 1–3, 4–7, 8–14, 15–30 (40 listings) | One more boundary, so more durations a buyer compares across two listings (12 and 15 days end up apart). Hong Kong & Macau reaches 48 of 50 options. |
| Other Hong Kong & Macau boundaries: 1–5, 6–15, 16–30 (35 listings) | Breaks the shared boundaries; 45 options and 5.96× leave less room. |
| Unlimited listings with one tier | Adding an option later would change the tiers of a published listing. |
| One Shopee listing per destination, with an inflated original price and a discount | Shopee Malaysia applies the 7× limit to discounted prices too. It does not solve the 50-option limit either, and it relies on promotions that expire. |
| Lazada copies Shopee (36 listings) | Safest if Lazada tightens its rules, but spreads sales over twice as many pages for nothing today. |
| Lazada at its largest (11 listings, Unlimited mixed in) | Exactly 60 options leaves no room to add one, and it mixes two purchases. |

## Limits used

The grouping uses the assignment's limits. Shopee's and Lazada's own documents differ in places, which is one more reason the limits are configuration:

| Limit | Used | Found in the platforms' documents |
|---|---|---|
| Shopee tiers | 2 | 2 (Shopee MY Seller Education Hub) |
| Shopee options per listing | 50 | 100 on Shopee Singapore, possibly for fashion only |
| Shopee price range | 7× | 7×, on the price and on the discounted price (Shopee MY Seller Education Hub) |
| Lazada tiers | 2 | 2 (Open Platform, `VARIATION_SIZE_LIMIT`) |
| Lazada options per listing | 60 | No total found; at most 50 options per tier (`OPTIONS_SIZE_LIMIT`) |

One price looks odd and is kept as the provider sets it: China's 1GB data plan costs more for 5 days (RM 8.76) than for 7 days (RM 8.40).
