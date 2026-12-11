# eSIM product and order system

Sells one provider's 570 eSIMs on our website, Shopee MY and Lazada MY. The design is in [docs/design.md](docs/design.md).

## Start

You need [Node.js](https://nodejs.org) 22.12+ or 24+, and [Docker](https://www.docker.com), running.

```sh
npm ci                 # install, and generate the database client
cp .env.example .env   # settings; the values in it work as they are
npm run db:up          # start PostgreSQL
npm run db:migrate     # create the tables
npm run seed           # load the 570 products
npm start              # start the system
```

`http://localhost:3100/health` then answers `{"status":"ok"}`. `npm run seed` can be run again at any time: it adds the products that are missing and leaves the others as they are.

PostgreSQL uses port 5433. If that is taken, change it in `docker-compose.yml` and in both addresses in `.env`.

## Test

```sh
npm test
npm run typecheck
```

The tests need the first three steps above. They create their own database, `esim_test`, and empty it as they go, so they refuse to run on a database whose name does not end in `_test`.

## Where things are

| Path | What it is |
|---|---|
| `docs/design.md` | The design, and why it is what it is |
| `docs/provider-api.md`, `data/provider-products.json` | The assignment's provider API and catalogue, unchanged |
| `prisma/` | Database schema, migrations, seed |
| `src/` | The system |
| `test/` | Tests |
