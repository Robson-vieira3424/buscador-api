-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "CouponStatus" AS ENUM ('PENDING', 'ACTIVE', 'IGNORED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "CouponScope" AS ENUM ('LISTED', 'SITEWIDE', 'CATEGORY', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "CouponSource" AS ENUM ('MANUAL', 'KABUM', 'CUPONOMIA', 'PROMOBIT', 'OTHER');

-- CreateEnum
CREATE TYPE "CouponConfidence" AS ENUM ('CONFIRMED', 'PROBABLE');

-- AlterTable
ALTER TABLE "Alert" ADD COLUMN     "couponCode" TEXT,
ADD COLUMN     "originalPrice" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "PricePoint" ADD COLUMN     "couponConfidence" "CouponConfidence",
ADD COLUMN     "couponId" INTEGER,
ADD COLUMN     "finalPrice" DECIMAL(10,2),
ADD COLUMN     "imageUrl" TEXT;

-- CreateTable
CREATE TABLE "Coupon" (
    "id" SERIAL NOT NULL,
    "code" TEXT,
    "store" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "discountType" "DiscountType" NOT NULL,
    "value" DECIMAL(10,2) NOT NULL,
    "minPurchase" DECIMAL(10,2),
    "maxDiscount" DECIMAL(10,2),
    "scope" "CouponScope" NOT NULL DEFAULT 'UNKNOWN',
    "categories" "Category"[] DEFAULT ARRAY[]::"Category"[],
    "excludes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selectionUrl" TEXT,
    "productIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selectionCheckedAt" TIMESTAMP(3),
    "appliesOnPix" BOOLEAN NOT NULL DEFAULT true,
    "validUntil" TIMESTAMP(3),
    "status" "CouponStatus" NOT NULL DEFAULT 'PENDING',
    "source" "CouponSource" NOT NULL DEFAULT 'MANUAL',
    "sourceUrl" TEXT,
    "rawText" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Coupon_dedupeKey_key" ON "Coupon"("dedupeKey");

-- CreateIndex
CREATE INDEX "Coupon_store_status_idx" ON "Coupon"("store", "status");

-- AddForeignKey
ALTER TABLE "PricePoint" ADD CONSTRAINT "PricePoint_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "Coupon"("id") ON DELETE SET NULL ON UPDATE CASCADE;
