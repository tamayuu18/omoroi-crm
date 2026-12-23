-- 求人マスタの重複統合（マージ）で削除した求人IDから、残した求人IDへの読み替えテーブル。
-- 候補者に送った求人票リンク（/share/jobs/<旧ID>/…）を統合後も開けるようにするために使う。
-- 統合の実行時（求人マスタ →「重複を整理」）と GET /api/setup でも自動作成されるので、
-- 通常はこのSQLを手で流す必要はない。SupabaseのSQL Editorで先に作っておきたい場合用。

CREATE TABLE IF NOT EXISTS "JobRedirect" (
  "fromId" TEXT NOT NULL,
  "toId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobRedirect_pkey" PRIMARY KEY ("fromId")
);

CREATE INDEX IF NOT EXISTS "JobRedirect_toId_idx" ON "JobRedirect"("toId");
