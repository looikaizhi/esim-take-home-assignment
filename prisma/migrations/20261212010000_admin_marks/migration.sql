-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "reviewedNotes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ProviderOrder" ADD COLUMN     "refundRequestedAt" TIMESTAMP(3);
