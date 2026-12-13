-- CreateIndex
CREATE INDEX "ProviderOrder_iccid_idx" ON "ProviderOrder"("iccid");

-- CreateIndex
CREATE INDEX "RefundItem_esimUnitId_idx" ON "RefundItem"("esimUnitId");

-- CreateIndex
CREATE INDEX "FinanceEntry_esimUnitId_idx" ON "FinanceEntry"("esimUnitId");
