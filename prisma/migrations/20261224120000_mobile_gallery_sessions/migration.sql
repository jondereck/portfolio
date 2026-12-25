-- Velora mobile sessions. Do not apply to production until reviewed.
CREATE TABLE "MobileGallerySession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "profileId" INTEGER NOT NULL,
    "sessionVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MobileGallerySession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MobileAuthAttempt" (
    "id" TEXT NOT NULL,
    "ticketHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "codeHash" TEXT,
    "userId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MobileAuthAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MobileGallerySession_tokenHash_key" ON "MobileGallerySession"("tokenHash");
CREATE INDEX "MobileGallerySession_userId_expiresAt_idx" ON "MobileGallerySession"("userId", "expiresAt");
CREATE UNIQUE INDEX "MobileAuthAttempt_ticketHash_key" ON "MobileAuthAttempt"("ticketHash");
CREATE UNIQUE INDEX "MobileAuthAttempt_codeHash_key" ON "MobileAuthAttempt"("codeHash");
CREATE INDEX "MobileAuthAttempt_expiresAt_idx" ON "MobileAuthAttempt"("expiresAt");

ALTER TABLE "MobileGallerySession" ADD CONSTRAINT "MobileGallerySession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
