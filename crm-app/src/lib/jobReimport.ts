// 登録済み求人の「再取込」：元求人票URLから取り直した下書きを、既存の求人に反映する。
//
// 取込ロジックの改善（記載内容を全て載せる等）を、過去に取り込んだ求人にも適用するために使う。
// 企業名・職種は人が直したものを尊重してそのまま残し、求人詳細・条件は取り直した内容で置き換える。
// 置き換えで消えてしまう行（手入力で足した条件など）は「再取込前の記載」として末尾に残す。

import type { Job } from '@prisma/client'
import { OTHER_SECTION_LABEL, type JobDraft } from './jobScrape'

export const PREVIOUS_SECTION_LABEL = '再取込前の記載'

const norm = (s: string) => s.replace(/[\s　]+/g, '').toLowerCase()

// 旧詳細のうち、新しい詳細に含まれていない行だけを返す（見出し行・空行は除く）。
// 「その他の記載事項」は取込が自動で付けた部分なので、取り直した内容で置き換える（残さない）。
export function linesMissingFrom(oldDetail: string | null | undefined, newDetail: string): string[] {
  if (!oldDetail?.trim()) return []
  const hay = norm(newDetail)
  const out: string[] = []
  let section: string | undefined
  for (const raw of oldDetail.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    const heading = line.match(/^【(.+?)】$/)
    if (heading) { section = heading[1].trim(); continue }
    if (!line || section === OTHER_SECTION_LABEL) continue
    if (/^案件番号\s*[:：]/.test(line)) continue
    const key = norm(line)
    if (key && !hay.includes(key)) out.push(line)
  }
  return out
}

export type ReimportPatch = Partial<Pick<Job, 'detail' | 'area' | 'salary' | 'employment' | 'feeRate' | 'sourceUrl'>>

// 取り直した下書きを既存求人に反映するための更新内容を作る。
// - detail: 下書きの詳細で置き換え、消える行があれば「再取込前の記載」として末尾に残す
// - area / salary / employment / feeRate: 空欄だったものだけ下書きで埋める（人が直した値は残す）
// - sourceUrl: 公開ページURLへ読み替えられた場合だけ更新する
export function buildReimportPatch(job: Job, draft: JobDraft): ReimportPatch {
  const patch: ReimportPatch = {}
  if (draft.detail) {
    const missing = linesMissingFrom(job.detail, draft.detail)
    patch.detail = missing.length
      ? `${draft.detail}\n\n【${PREVIOUS_SECTION_LABEL}】\n${missing.join('\n')}`
      : draft.detail
  }
  if (!job.area && draft.area) patch.area = draft.area
  if (!job.salary && draft.salary) patch.salary = draft.salary
  if (!job.employment && draft.employment) patch.employment = draft.employment
  if (!job.feeRate && draft.feeRate) patch.feeRate = draft.feeRate
  if (draft.sourceUrl && draft.sourceUrl !== job.sourceUrl) patch.sourceUrl = draft.sourceUrl
  return patch
}
