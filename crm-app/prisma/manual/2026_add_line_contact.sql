-- 公式LINE連携: LINEの友だち（userId）と顧客の紐づけテーブルを追加する手動マイグレーション。
-- ローカルにターミナルが無い場合は、この内容を Supabase の SQL Editor に貼り付けて Run してください。
-- （デプロイ後に GET /api/setup を1回開くだけでも同じ内容が反映されます）
-- 再実行しても安全なように IF NOT EXISTS / 例外ガードを付けています。

CREATE TABLE IF NOT EXISTS "LineContact" (
  "lineUserId" TEXT NOT NULL,
  "displayName" TEXT,
  "customerId" TEXT,
  "status" TEXT NOT NULL DEFAULT '未紐づけ',
  "note" TEXT,
  "lastMessage" TEXT,
  "lastMessageAt" TIMESTAMP(3),
  "followedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "linkedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LineContact_pkey" PRIMARY KEY ("lineUserId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LineContact_customerId_key" ON "LineContact"("customerId");
CREATE INDEX IF NOT EXISTS "LineContact_status_idx" ON "LineContact"("status");
DO $$ BEGIN
  ALTER TABLE "LineContact" ADD CONSTRAINT "LineContact_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
