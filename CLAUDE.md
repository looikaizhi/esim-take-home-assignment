# eSIM product and order system

Take-home assignment: sell one provider's eSIMs on our website, Shopee MY and Lazada MY. Reviewers weigh listing grouping and the data model first, then order, idempotency and refund correctness, then tests and README.

## Read first

- [docs/design.md](docs/design.md): the agreed design. Read the matching section before touching the schema, card states, refunds, money, pricing or an integration. Its decisions were settled with the owner: where code and design disagree, or the design fails, stop and ask.
- `docs-matt/listing-grouping-draft.md` (local only): the agreed grouping tables and reasoning, for grouping work. Its price-ratio figures under "What the data dictates" are wrong; generate them by script.

## Hard rules

**Money**

1. Money is `Decimal` from the API to the database, rounded once, half up, by the one shared function. APIs return money as strings.
2. Profit is the sum of `FinanceEntry` rows, each with a unique `ref`. Estimates are calculated on demand and stay out of the ledger.
3. Every eSIM bought records its cost, before anything else decides what happens to the card.

**Buying and state**

4. Save the idempotency key before calling the provider. Unknown result: same key. New key: only after a definite failure, and a rejection that follows an unknown result is not one.
5. A transaction that moves a card, or opens or decides a refund, takes the order lock first.
6. Change a status with a conditional update on the old status. Zero rows updated means stop, after rule 3.
7. Commit before calling an external service. Sole exception: the shop token refresh.

**Boundaries**

8. Verify a webhook's signature on the raw body, then parse it with zod. External field names stay in `src/provider/` and `src/channels/`.
9. Published listings keep their code, SKUs and tiers. Grow them by adding options; take a product off sale with stock 0.
10. Shop tokens and buyer details are encrypted at rest. Logs carry ids only. A held or refunded card's LPA leaves the system in no response.

**Tests**

11. Business tests run on real PostgreSQL, start from what a channel sends, assert how many eSIMs were bought, check each ledger row, and use expected values worked out by hand.

## Working here

- Work comes as tickets: `docs-matt/agents/issue-tracker.md` says where they live and how to pick one.
- `docs-matt/` is local only and ignored by Git. Committed files never link into it, apart from this one.
- Git is local: commit after each finished ticket. Pushing is the owner's job.
- Everything in the repository is in English.
- Approved libraries: NestJS, Prisma with `@prisma/adapter-pg`, zod, Vitest, supertest, React, Vite, Ant Design. Keep the three Prisma packages on one pinned version.
