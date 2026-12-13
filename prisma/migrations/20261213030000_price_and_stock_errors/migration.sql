-- A price push and a stock push each keep their own failure: one no longer hides the other.
ALTER TABLE "ListingVariation" ADD COLUMN "priceError" TEXT, ADD COLUMN "stockError" TEXT;
UPDATE "ListingVariation" SET "stockError" = substring("pushError" from 8) WHERE "pushError" LIKE 'Stock: %';
UPDATE "ListingVariation" SET "priceError" = CASE WHEN "pushError" LIKE 'Price: %' THEN substring("pushError" from 8) ELSE "pushError" END
  WHERE "pushError" IS NOT NULL AND "pushError" NOT LIKE 'Stock: %';
ALTER TABLE "ListingVariation" DROP COLUMN "pushError";
