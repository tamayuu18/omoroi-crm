// 登録済み求人の「再取込」：元求人票URLから取り直した下書きを、既存の求人に反映する。
//
// 取込ロジックの改善（記載内容を全て載せる等）を、過去に取り込んだ求人にも適用するために使う。
// 企業名・職種は人が直したものを尊重してそのまま残し、求人詳細・条件は取り直した内容で丸ごと置き換える
// （以前の取込で付いた内容は残さない。手入力の補足はメモ欄に書く運用）。

import type { Job } from '@prisma/client'
import type { JobDraft } from './jobScrape'

export type ReimportPatch = Partial<Pick<Job, 'detail' | 'area' | 'salary' | 'employment' | 'feeRate' | 'sourceUrl'>>

// 取り直した下書きを既存求人に反映するための更新内容を作る。
// - detail: 下書きの詳細で置き換える
// - area / salary / employment / feeRate: 空欄だったものだけ下書きで埋める（人が直した値は残す）
// - sourceUrl: 公開ページURLへ読み替えられた場合だけ更新する
export function buildReimportPatch(job: Job, draft: JobDraft): ReimportPatch {
  const patch: ReimportPatch = {}
  if (draft.detail && draft.detail !== job.detail) patch.detail = draft.detail
  if (!job.area && draft.area) patch.area = draft.area
  if (!job.salary && draft.salary) patch.salary = draft.salary
  if (!job.employment && draft.employment) patch.employment = draft.employment
  if (!job.feeRate && draft.feeRate) patch.feeRate = draft.feeRate
  if (draft.sourceUrl && draft.sourceUrl !== job.sourceUrl) patch.sourceUrl = draft.sourceUrl
  return patch
}
