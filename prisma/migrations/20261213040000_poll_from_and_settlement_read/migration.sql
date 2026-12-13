-- AlterTable
ALTER TABLE "Shop" ADD COLUMN "pollFrom" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "settlementReadAt" TIMESTAMP(3);
