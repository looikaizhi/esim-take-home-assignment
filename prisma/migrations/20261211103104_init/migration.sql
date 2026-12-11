-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('WEBSITE', 'SHOPEE', 'LAZADA');

-- CreateEnum
CREATE TYPE "CredentialStatus" AS ENUM ('ACTIVE', 'NEEDS_REAUTH');

-- CreateEnum
CREATE TYPE "ProductType" AS ENUM ('DAILY_PACK', 'DATA_PACK');

-- CreateEnum
CREATE TYPE "UnitStatus" AS ENUM ('QUEUED', 'PURCHASING', 'ISSUED', 'DELIVERED', 'FAILED', 'CANCELLED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "AttemptStatus" AS ENUM ('PENDING', 'SUBMITTED', 'ISSUED', 'FAILED', 'CANCELLED', 'EXTRA');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "EntrySource" AS ENUM ('CHANNEL', 'PROVIDER_COST', 'PROVIDER_CREDIT');

-- CreateEnum
CREATE TYPE "EventSource" AS ENUM ('PROVIDER', 'SHOPEE', 'LAZADA');

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "name" TEXT NOT NULL,
    "externalShopId" TEXT,
    "lastPolledAt" TIMESTAMP(3),

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopCredential" (
    "shopId" TEXT NOT NULL,
    "accessTokenEnc" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshExpiresAt" TIMESTAMP(3) NOT NULL,
    "authExpiresAt" TIMESTAMP(3),
    "keyVersion" INTEGER NOT NULL,
    "status" "CredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopCredential_pkey" PRIMARY KEY ("shopId")
);

-- CreateTable
CREATE TABLE "ProviderProduct" (
    "productCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "productType" "ProductType" NOT NULL,
    "destination" TEXT NOT NULL,
    "quotaGb" INTEGER,
    "usageDays" INTEGER NOT NULL,
    "validityDays" INTEGER NOT NULL,
    "netPriceUsd" DECIMAL(12,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "raw" JSONB NOT NULL,

    CONSTRAINT "ProviderProduct_pkey" PRIMARY KEY ("productCode")
);

-- CreateTable
CREATE TABLE "Listing" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "externalItemId" TEXT,

    CONSTRAINT "Listing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingVariation" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "dataOption" TEXT NOT NULL,
    "daysOption" INTEGER NOT NULL,
    "productCode" TEXT NOT NULL,
    "externalSkuId" TEXT,
    "priceOverrideMyr" DECIMAL(12,2),
    "publishedPriceMyr" DECIMAL(12,2),
    "publishedInStock" BOOLEAN NOT NULL DEFAULT true,
    "pushError" TEXT,

    CONSTRAINT "ListingVariation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "channelStatus" TEXT NOT NULL,
    "placedAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "buyerPaidMyr" DECIMAL(12,2),
    "buyerRegion" TEXT,
    "isRepeatBuyer" BOOLEAN NOT NULL DEFAULT false,
    "pageToken" TEXT,
    "reviewNote" TEXT,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderBuyerPii" (
    "orderId" TEXT NOT NULL,
    "buyerIdHash" TEXT,
    "buyerIdEnc" TEXT,
    "nameEnc" TEXT,
    "phoneEnc" TEXT,
    "emailEnc" TEXT,
    "keyVersion" INTEGER NOT NULL,
    "purgeAfter" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderBuyerPii_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalItemId" TEXT NOT NULL,
    "sellerSku" TEXT NOT NULL,
    "listingVariationId" TEXT,
    "productCode" TEXT,
    "unitPriceMyr" DECIMAL(12,2) NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EsimUnit" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "status" "UnitStatus" NOT NULL DEFAULT 'QUEUED',
    "iccid" TEXT,
    "lpa" TEXT,
    "imsi" TEXT,
    "msisdn" TEXT,
    "latestActivationAt" TIMESTAMP(3),
    "providerOrderStatus" TEXT,
    "providerOrderStatusAt" TIMESTAMP(3),
    "profileState" TEXT,
    "profileStateAt" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "deliveryStartedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "terminatedAt" TIMESTAMP(3),
    "terminateError" TEXT,

    CONSTRAINT "EsimUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderOrder" (
    "id" TEXT NOT NULL,
    "esimUnitId" TEXT NOT NULL,
    "activeUnitId" TEXT,
    "attemptNo" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "channelOrderNo" TEXT NOT NULL,
    "providerOrderNo" TEXT,
    "productCode" TEXT NOT NULL,
    "netPriceUsd" DECIMAL(12,2) NOT NULL,
    "fxRate" DECIMAL(12,6) NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'PENDING',
    "outcomeUnknown" BOOLEAN NOT NULL DEFAULT false,
    "failureCode" TEXT,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundCase" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalRefundId" TEXT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT,
    "buyerRefundMyr" DECIMAL(12,2),
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "RefundCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundItem" (
    "id" TEXT NOT NULL,
    "refundCaseId" TEXT NOT NULL,
    "esimUnitId" TEXT NOT NULL,
    "activeUnitId" TEXT,
    "pickedAt" TIMESTAMP(3),
    "buyerRefundMyr" DECIMAL(12,2),
    "providerRequestedAt" TIMESTAMP(3),
    "providerRefundUsd" DECIMAL(12,2),
    "providerRefundedAt" TIMESTAMP(3),

    CONSTRAINT "RefundItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceEntry" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "esimUnitId" TEXT,
    "source" "EntrySource" NOT NULL,
    "ref" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "fxRate" DECIMAL(12,6),
    "amountMyr" DECIMAL(12,2) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinanceEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundEvent" (
    "id" TEXT NOT NULL,
    "source" "EventSource" NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "tries" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "InboundEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shop_code_key" ON "Shop"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_channel_externalShopId_key" ON "Shop"("channel", "externalShopId");

-- CreateIndex
CREATE UNIQUE INDEX "Listing_shopId_code_key" ON "Listing"("shopId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ListingVariation_sku_key" ON "ListingVariation"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "ListingVariation_listingId_dataOption_daysOption_key" ON "ListingVariation"("listingId", "dataOption", "daysOption");

-- CreateIndex
CREATE UNIQUE INDEX "ListingVariation_listingId_productCode_key" ON "ListingVariation"("listingId", "productCode");

-- CreateIndex
CREATE UNIQUE INDEX "Order_pageToken_key" ON "Order"("pageToken");

-- CreateIndex
CREATE INDEX "Order_placedAt_idx" ON "Order"("placedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_shopId_externalOrderId_key" ON "Order"("shopId", "externalOrderId");

-- CreateIndex
CREATE INDEX "OrderBuyerPii_buyerIdHash_idx" ON "OrderBuyerPii"("buyerIdHash");

-- CreateIndex
CREATE INDEX "OrderBuyerPii_purgeAfter_idx" ON "OrderBuyerPii"("purgeAfter");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_orderId_externalItemId_key" ON "OrderItem"("orderId", "externalItemId");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_iccid_key" ON "EsimUnit"("iccid");

-- CreateIndex
CREATE INDEX "EsimUnit_status_idx" ON "EsimUnit"("status");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_orderItemId_seq_key" ON "EsimUnit"("orderItemId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrder_activeUnitId_key" ON "ProviderOrder"("activeUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrder_idempotencyKey_key" ON "ProviderOrder"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrder_channelOrderNo_key" ON "ProviderOrder"("channelOrderNo");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrder_providerOrderNo_key" ON "ProviderOrder"("providerOrderNo");

-- CreateIndex
CREATE INDEX "ProviderOrder_status_nextRunAt_idx" ON "ProviderOrder"("status", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrder_esimUnitId_attemptNo_key" ON "ProviderOrder"("esimUnitId", "attemptNo");

-- CreateIndex
CREATE UNIQUE INDEX "RefundCase_orderId_externalRefundId_key" ON "RefundCase"("orderId", "externalRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundItem_activeUnitId_key" ON "RefundItem"("activeUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundItem_refundCaseId_esimUnitId_key" ON "RefundItem"("refundCaseId", "esimUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceEntry_ref_key" ON "FinanceEntry"("ref");

-- CreateIndex
CREATE INDEX "FinanceEntry_orderId_idx" ON "FinanceEntry"("orderId");

-- CreateIndex
CREATE INDEX "InboundEvent_nextRunAt_idx" ON "InboundEvent"("nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboundEvent_source_dedupKey_key" ON "InboundEvent"("source", "dedupKey");

-- AddForeignKey
ALTER TABLE "ShopCredential" ADD CONSTRAINT "ShopCredential_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Listing" ADD CONSTRAINT "Listing_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingVariation" ADD CONSTRAINT "ListingVariation_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "Listing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingVariation" ADD CONSTRAINT "ListingVariation_productCode_fkey" FOREIGN KEY ("productCode") REFERENCES "ProviderProduct"("productCode") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderBuyerPii" ADD CONSTRAINT "OrderBuyerPii_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_listingVariationId_fkey" FOREIGN KEY ("listingVariationId") REFERENCES "ListingVariation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EsimUnit" ADD CONSTRAINT "EsimUnit_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderOrder" ADD CONSTRAINT "ProviderOrder_esimUnitId_fkey" FOREIGN KEY ("esimUnitId") REFERENCES "EsimUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundCase" ADD CONSTRAINT "RefundCase_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_refundCaseId_fkey" FOREIGN KEY ("refundCaseId") REFERENCES "RefundCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_esimUnitId_fkey" FOREIGN KEY ("esimUnitId") REFERENCES "EsimUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_esimUnitId_fkey" FOREIGN KEY ("esimUnitId") REFERENCES "EsimUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
