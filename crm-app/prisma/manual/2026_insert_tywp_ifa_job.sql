-- 自社求人の登録：株式会社TYウェルス・パートナーズ「営業職（IFA）」
-- 出典: https://tywp.co.jp/recruit（2026-12-03 取得）／会社概要: https://tywp.co.jp/about
-- ローカルにターミナルが無い場合は、この内容を Supabase の SQL Editor に貼り付けて Run してください。
-- 再実行しても安全なように、同じ id があれば内容を上書きします。

INSERT INTO "Job" ("id", "company", "title", "area", "salary", "employment", "feeRate", "status", "source", "sourceUrl", "detail", "note", "createdAt", "updatedAt")
VALUES (
  'job_tywp_ifa_sales',
  '株式会社TYウェルス・パートナーズ',
  '営業職（IFA）',
  E'東京都中央区日本橋（本社）・大阪府大阪市中央区（大阪支店）／業務委託は基本在宅\n本社：〒103-0014 東京都中央区日本橋蛎殻町1-6-3 VORT茅場町Ⅰ 4階\n大阪支店：〒541-0048 大阪府大阪市中央区瓦町4-4-14 日宝ニュー本町ビル504',
  '経験に応ず（業務委託は完全成果報酬）',
  '正社員・業務委託',
  NULL,
  '募集中',
  'own',
  'https://tywp.co.jp/recruit',
  E'【企業名】\n株式会社TYウェルス・パートナーズ（富裕層のためのプライベートバンク／IFA）\n\n【職種】\n営業職（IFA）\n\n【雇用形態】\n①正社員\n②業務委託\n\n【業務内容】\n①企業や富裕層向け資産運用・金融を含む総合的なサービスの提供、新規開拓 等\n②IFA（独立系フィナンシャルアドバイザー）\n\n【勤務地】\n①本社および支店（状況により決定）\n　本社：〒103-0014 東京都中央区日本橋蛎殻町1-6-3 VORT茅場町Ⅰ 4階（TEL 03-5801-9816）\n　大阪支店：〒541-0048 大阪府大阪市中央区瓦町4-4-14 日宝ニュー本町ビル504（TEL 06-4300-3106）\n②基本在宅（オフィス利用可）\n\n【給与】\n経験に応ず\n\n【試用期間】\n①3ヶ月間\n②なし\n\n【応募条件】\n①経験・未経験問わず\n②経験者のみ\n\n【就業時間】\n①09:00〜18:00（実働8時間）\n②完全成果報酬\n\n【休日・休暇】\n①完全週休2日制（土・日・祝祭日）\n②規定なし\n\n【採用プロセス】\n書類選考 → 面談（配属先部署責任者）→ 内定 → 入社\n※状況に応じて、選考回数が変更になる可能性があります\n※面接日、入社日はご相談に応じます\n\n【その他】\n※詳細は面接時にお伝えします\n※選考に必要な書類を提出していただく可能性があります\n\n【会社概要】\n会社名：株式会社TYウェルス・パートナーズ\n代表者：中村 光一\n資本金：1,000万円\n営業日時：月〜金（祝日を除く）09:00〜18:00\n事業内容：企業・富裕層向け資産運用コンサルティング（金融商品仲介業／IFA）\n\n【出典】\nhttps://tywp.co.jp/recruit（2026-12-03 取得）',
  E'自社求人（媒体を介さず企業と直接）。①は正社員、②は業務委託の条件。\n同社サイトでは他に 総務職／事務職／秘書／営業代行業務（テレアポ）／ポートフォリオコンサルタント／戦略コンサルタント も募集中。',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO UPDATE SET
  "company"    = EXCLUDED."company",
  "title"      = EXCLUDED."title",
  "area"       = EXCLUDED."area",
  "salary"     = EXCLUDED."salary",
  "employment" = EXCLUDED."employment",
  "source"     = EXCLUDED."source",
  "sourceUrl"  = EXCLUDED."sourceUrl",
  "detail"     = EXCLUDED."detail",
  "note"       = EXCLUDED."note",
  "updatedAt"  = CURRENT_TIMESTAMP;
