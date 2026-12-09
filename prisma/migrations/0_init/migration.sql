-- CreateEnum
CREATE TYPE "Category" AS ENUM ('GPU', 'SSD', 'CPU', 'OTHER');

-- CreateEnum
CREATE TYPE "WatchType" AS ENUM ('PRODUCT_URL', 'SEARCH');

-- CreateTable
CREATE TABLE "Watch" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "category" "Category" NOT NULL DEFAULT 'OTHER',
    "type" "WatchType" NOT NULL,
    "url" TEXT,
    "query" TEXT,
    "mustInclude" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mustExclude" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetPrice" DECIMAL(10,2),
    "dropPercent" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Watch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricePoint" (
    "id" SERIAL NOT NULL,
    "watchId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "url" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "inStock" BOOLEAN NOT NULL DEFAULT true,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PricePoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" SERIAL NOT NULL,
    "watchId" INTEGER NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "url" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "PricePoint_watchId_collectedAt_idx" ON "PricePoint"("watchId", "collectedAt");

-- CreateIndex
CREATE INDEX "Alert_watchId_sentAt_idx" ON "Alert"("watchId", "sentAt");

-- AddForeignKey
ALTER TABLE "PricePoint" ADD CONSTRAINT "PricePoint_watchId_fkey" FOREIGN KEY ("watchId") REFERENCES "Watch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_watchId_fkey" FOREIGN KEY ("watchId") REFERENCES "Watch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
