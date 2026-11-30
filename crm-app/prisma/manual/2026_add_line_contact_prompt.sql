-- 公式LINE連携: 本人確認の案内を送った回数・日時を LineContact に追加する手動マイグレーション。
-- 既存の友だち（Webhook設定前からやり取りしている人）への自動返信を止めるために使う。
-- Supabase の SQL Editor に貼り付けて Run するか、デプロイ後に GET /api/setup を1回開いてください。

ALTER TABLE "LineContact" ADD COLUMN IF NOT EXISTS "promptedAt" TIMESTAMP(3);
ALTER TABLE "LineContact" ADD COLUMN IF NOT EXISTS "promptCount" INTEGER NOT NULL DEFAULT 0;
