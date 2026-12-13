-- AlterTable
ALTER TABLE "RefundCase" ADD COLUMN "replacedRefundId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "RefundCase_orderId_replacedRefundId_key" ON "RefundCase"("orderId", "replacedRefundId");
