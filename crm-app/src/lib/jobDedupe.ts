// 求人マスタの重複（同じ求人票URLで複数登録されたもの）の検出と統合（マージ）。
//
// - 「確実な重複」= 元求人票URLが同じ（表記ゆれを正規化して比較）かつ企業名も同じもの。自動で統合する。
// - 「要確認」= URLは同じだが企業名が違う／企業名・職種は同じだがURLが違う（または無い）もの。
//   取り違えの可能性があるので一覧に出すだけで、何も変更しない。
//
// 統合では、提案履歴の多い求人（同数なら登録が古い方）を残し、他の求人の提案履歴を残す方へ付け替えてから削除する。
// 残す方で空欄の項目（勤務地・年収など）は削除する方の値で埋め、メモは両方を残す。
// 削除した求人IDは JobRedirect に記録し、候補者に送った求人票リンクが統合後も開けるようにする。

import type { Job, Prisma } from '@prisma/client'
import { detectSource, toJobuddyPublicUrl, extractJobinsId } from './jobScrape'
import { normalizeGlyphs } from './text'

// ===== 正規化 =====

// 計測用などURL中の案件を特定しないクエリ引数
const TRACKING_PARAM = /^(utm_\w*|fbclid|gclid|yclid|msclkid|_ga|_gl|ref|referrer|from|source)$/i

// 元求人票URLを「同じ案件なら同じ文字列」になるように正規化する。
// 比較専用で、画面に出したり保存したりはしない。
// - jobuddy: 管理画面URL・応募URL・公開ページURLを公開ページURLに揃える
// - ジョビンズ: 案件UUIDだけで比較する（一覧・詳細・API など経路違いのURLを同一視）
// - その他: スキーム/ホストの大文字小文字・www.・末尾スラッシュ・#・計測用クエリの有無を無視する
export function normalizeJobUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return s.toLowerCase()
  }
  const source = detectSource(u.href)
  if (source === 'jobuddy') {
    const pub = toJobuddyPublicUrl(u.href)
    if (pub !== u.href) return pub.toLowerCase()
  }
  if (source === 'jobins') {
    const id = extractJobinsId(u.href)
    if (id) return `jobins:${id.toLowerCase()}`
  }
  u.hash = ''
  u.protocol = 'https:'
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '')
  u.port = ''
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) u.searchParams.delete(key)
  }
  u.searchParams.sort()
  u.pathname = u.pathname.replace(/\/+$/, '') || '/'
  // 大文字小文字の違いだけのURLは同じ案件とみなす（主要媒体のURLは小文字）
  return u.toString().toLowerCase()
}

// 企業名の比較用正規化：空白・全角半角・法人格の表記（株式会社／(株)／㈱）の違いを無視する
export function normalizeCompanyName(s: string | null | undefined): string {
  if (!s) return ''
  return normalizeGlyphs(s)
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/株式会社|有限会社|合同会社|合資会社|\(株\)|\(有\)|㈱|㈲/g, '')
    .toLowerCase()
}

// 職種名の比較用正規化（空白・全角半角・記号の違いを無視）
export function normalizeJobTitle(s: string | null | undefined): string {
  if (!s) return ''
  return normalizeGlyphs(s)
    .normalize('NFKC')
    .replace(/[\s\u3000・･、，,。.／/｜|「」『』【】()（）\[\]［］〈〉《》<>＜＞\-ー－~〜～_＿]/g, '')
    .toLowerCase()
}

// ===== 重複の検出（純粋関数）=====

// 重複判定に使う求人の情報（一覧表示用の項目＋統合で引き継ぐ項目＋提案件数）
export type DedupeJob = Pick<
  Job,
  'id' | 'company' | 'title' | 'area' | 'salary' | 'employment' | 'feeRate' | 'status' | 'source' | 'sourceUrl' | 'detail' | 'note' | 'createdAt' | 'updatedAt'
> & { proposalCount: number }

// 画面・APIで返す求人（求人票本文 detail / 社内メモ note は含めない）
export type DedupeJobView = Omit<DedupeJob, 'detail' | 'note'>

export type DuplicateGroup = {
  key: string
  // url: 元求人票URLが同じ / name: 企業名・職種が同じ（URLは違うか無い）
  kind: 'url' | 'name'
  // true なら自動統合してよい（URLも企業名も同じ）。false は要確認＝変更しない
  sure: boolean
  reason: string
  // 統合で残す求人のID（sure のときだけ意味を持つ）
  keeperId: string
  jobs: DedupeJobView[]
}

export function toDedupeJobView(j: DedupeJob): DedupeJobView {
  const { detail: _detail, note: _note, ...rest } = j
  void _detail
  void _note
  return rest
}

// 統合で残す求人を選ぶ：提案履歴が多いもの → 登録が古いもの
export function pickKeeper<T extends Pick<DedupeJob, 'id' | 'proposalCount' | 'createdAt'>>(jobs: T[]): T {
  return [...jobs].sort((a, b) =>
    b.proposalCount - a.proposalCount || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  )[0]
}

const byCreated = <T extends Pick<DedupeJob, 'createdAt' | 'id'>>(a: T, b: T) =>
  a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)

export function findDuplicateGroups(jobs: DedupeJob[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = []

  // 1) 元求人票URLが同じもの
  const byUrl = new Map<string, DedupeJob[]>()
  for (const j of jobs) {
    const key = normalizeJobUrl(j.sourceUrl)
    if (!key) continue
    const list = byUrl.get(key)
    if (list) list.push(j)
    else byUrl.set(key, [j])
  }
  // URLグループに入った求人は、そのグループの代表（残す求人）として名前判定に参加させる
  const unit = new Map<string, DedupeJob>() // jobId → 代表
  for (const [key, list] of byUrl) {
    if (list.length < 2) continue
    const keeper = pickKeeper(list)
    const companies = new Set(list.map(j => normalizeCompanyName(j.company)))
    const sure = companies.size === 1
    groups.push({
      key: `url:${key}`,
      kind: 'url',
      sure,
      reason: sure ? '元求人票URLと企業名が同じ' : '元求人票URLは同じだが企業名が異なる',
      keeperId: keeper.id,
      jobs: list.sort(byCreated).map(toDedupeJobView),
    })
    for (const j of list) unit.set(j.id, keeper)
  }

  // 2) 企業名・職種が同じもの（URLグループは代表1件として数える）
  const byName = new Map<string, Map<string, DedupeJob>>()
  for (const j of jobs) {
    const company = normalizeCompanyName(j.company)
    const title = normalizeJobTitle(j.title)
    if (!company || !title) continue
    const rep = unit.get(j.id) ?? j
    const key = `${company}\u0000${title}`
    const m = byName.get(key) ?? new Map<string, DedupeJob>()
    m.set(rep.id, rep)
    byName.set(key, m)
  }
  for (const [key, m] of byName) {
    if (m.size < 2) continue
    const list = [...m.values()]
    const hasUrl = list.some(j => normalizeJobUrl(j.sourceUrl))
    groups.push({
      key: `name:${key.replace('\u0000', '/')}`,
      kind: 'name',
      sure: false,
      reason: hasUrl ? '企業名・職種は同じだが元求人票URLが異なる（または片方に無い）' : '企業名・職種は同じだが元求人票URLが無い',
      keeperId: pickKeeper(list).id,
      jobs: list.sort(byCreated).map(toDedupeJobView),
    })
  }

  // 確実な重複を先に、その中では件数の多い順
  return groups.sort((a, b) => Number(b.sure) - Number(a.sure) || b.jobs.length - a.jobs.length || a.key.localeCompare(b.key))
}

// ===== 統合内容（純粋関数）=====

export type MergePatch = Partial<Pick<Job, 'area' | 'salary' | 'employment' | 'feeRate' | 'detail' | 'note' | 'status' | 'source' | 'sourceUrl'>>

// 残す求人（keeper）に、削除する求人（others）の内容を引き継ぐための更新内容を作る。
// - 空欄の項目は、更新が新しい求人の値から順に埋める（入力済みの値は上書きしない）
// - メモは両方を残す（同じ内容は1つに）
// - 募集状況はグループ内で最後に更新された求人のもの（最新の人の判断）に合わせる
// - 取得元が未設定／手入力なら、媒体が分かっている求人の取得元を引き継ぐ
export function buildMergePatch(
  keeper: Pick<Job, 'id' | 'area' | 'salary' | 'employment' | 'feeRate' | 'detail' | 'note' | 'status' | 'source' | 'sourceUrl' | 'updatedAt'>,
  others: Pick<Job, 'id' | 'area' | 'salary' | 'employment' | 'feeRate' | 'detail' | 'note' | 'status' | 'source' | 'sourceUrl' | 'updatedAt'>[],
): MergePatch {
  const patch: MergePatch = {}
  const sorted = [...others].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
  const fill = (field: 'area' | 'salary' | 'employment' | 'feeRate' | 'detail' | 'sourceUrl') => {
    if (keeper[field]?.trim()) return
    const v = sorted.map(o => o[field]).find(x => x?.trim())
    if (v) patch[field] = v
  }
  fill('area')
  fill('salary')
  fill('employment')
  fill('feeRate')
  fill('detail')
  fill('sourceUrl')

  const notes: string[] = []
  for (const n of [keeper.note, ...sorted.map(o => o.note)]) {
    const t = n?.trim()
    if (t && !notes.some(x => x.replace(/\s+/g, '') === t.replace(/\s+/g, ''))) notes.push(t)
  }
  const mergedNote = notes.join('\n')
  if (mergedNote !== (keeper.note ?? '')) patch.note = mergedNote || null

  const latest = [keeper, ...sorted].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
  if (latest.status !== keeper.status) patch.status = latest.status

  if (!keeper.source || keeper.source === 'manual') {
    const src = sorted.map(o => o.source).find(s => s && s !== 'manual')
    if (src) patch.source = src
  }
  return patch
}

// ===== 実行（DB）=====
import { prisma } from './prisma'
import { ensureJobRedirectTable } from './schema'

const DEDUPE_SELECT = {
  id: true, company: true, title: true, area: true, salary: true, employment: true, feeRate: true,
  status: true, source: true, sourceUrl: true, detail: true, note: true, createdAt: true, updatedAt: true,
  _count: { select: { proposals: true } },
} satisfies Prisma.JobSelect

async function loadDedupeJobs(where?: Prisma.JobWhereInput): Promise<DedupeJob[]> {
  const rows = await prisma.job.findMany({ where, select: DEDUPE_SELECT })
  return rows.map(({ _count, ...j }) => ({ ...j, proposalCount: _count.proposals }))
}

// 求人マスタ全体の重複一覧
export async function findDuplicateJobs(): Promise<DuplicateGroup[]> {
  return findDuplicateGroups(await loadDedupeJobs())
}

// 指定URLと同じ案件として登録済みの求人（取込時の重複チェック用）。excludeId は編集中の求人自身
export async function findJobsByUrl(url: string, excludeId?: string): Promise<DedupeJobView[]> {
  const key = normalizeJobUrl(url)
  if (!key) return []
  const rows = await prisma.job.findMany({ where: { sourceUrl: { not: null } }, select: { id: true, sourceUrl: true } })
  const ids = rows.filter(r => r.id !== excludeId && normalizeJobUrl(r.sourceUrl) === key).map(r => r.id)
  if (!ids.length) return []
  const jobs = await loadDedupeJobs({ id: { in: ids } })
  return jobs.sort((a, b) => b.proposalCount - a.proposalCount || byCreated(a, b)).map(toDedupeJobView)
}

export type MergeResult = { keeperId: string; deletedIds: string[]; movedProposals: number; changed: string[] }

// 1グループを統合する。keeperId を残し、dupIds の提案履歴を keeperId に付け替えてから dupIds を削除する。
// 事前に ensureJobRedirectTable() を呼んでおくこと（mergeDuplicateJobs が行う）。
export async function mergeJobGroup(keeperId: string, dupIds: string[]): Promise<MergeResult> {
  const ids = [...new Set(dupIds.filter(id => id !== keeperId))]
  if (!ids.length) return { keeperId, deletedIds: [], movedProposals: 0, changed: [] }
  const jobs = await prisma.job.findMany({ where: { id: { in: [keeperId, ...ids] } } })
  const keeper = jobs.find(j => j.id === keeperId)
  if (!keeper) throw new Error('残す求人が見つかりません（既に統合済みの可能性があります）')
  const others = jobs.filter(j => j.id !== keeperId)
  if (others.length !== ids.length) throw new Error('統合する求人の一部が見つかりません（既に統合済みの可能性があります）')

  const patch = buildMergePatch(keeper, others)
  return prisma.$transaction(async tx => {
    const moved = await tx.jobProposal.updateMany({ where: { jobId: { in: ids } }, data: { jobId: keeperId } })
    if (Object.keys(patch).length) await tx.job.update({ where: { id: keeperId }, data: patch })
    // 過去に削除したIDが今回削除する求人を指していれば、残す求人へ付け替える（読み替えの連鎖を作らない）
    await tx.jobRedirect.updateMany({ where: { toId: { in: ids } }, data: { toId: keeperId } })
    await tx.jobRedirect.createMany({ data: ids.map(fromId => ({ fromId, toId: keeperId })), skipDuplicates: true })
    await tx.job.deleteMany({ where: { id: { in: ids } } })
    return { keeperId, deletedIds: ids, movedProposals: moved.count, changed: Object.keys(patch) }
  })
}

export type MergeRequestGroup = { keeperId: string; ids: string[] }
export type MergeDuplicatesResult = {
  merged: MergeResult[]
  skipped: { ids: string[]; reason: string }[]
}

// 画面で確認したグループを統合する。実行直前に重複を取り直し、
// 「確実な重複」として残っているグループ（の一部）だけを統合する（画面を開いたまま他の人が編集した場合の取り違え防止）。
export async function mergeDuplicateJobs(requested: MergeRequestGroup[]): Promise<MergeDuplicatesResult> {
  await ensureJobRedirectTable()
  const fresh = await findDuplicateJobs()
  const result: MergeDuplicatesResult = { merged: [], skipped: [] }
  for (const req of requested) {
    const ids = [...new Set([req.keeperId, ...req.ids])]
    const group = fresh.find(g => g.sure && ids.every(id => g.jobs.some(j => j.id === id)))
    if (!group || ids.length < 2) {
      result.skipped.push({ ids, reason: '確実な重複ではなくなっています（内容が変更されたか、既に統合済み）' })
      continue
    }
    try {
      result.merged.push(await mergeJobGroup(req.keeperId, ids.filter(id => id !== req.keeperId)))
    } catch (e) {
      result.skipped.push({ ids, reason: e instanceof Error ? e.message : '統合に失敗しました' })
    }
  }
  return result
}

// 統合で削除された求人IDなら、残した求人IDを返す（候補者向け求人票リンクの読み替え用）。
// テーブルが無い環境（まだ一度も統合していない）では undefined。
export async function resolveJobRedirect(id: string): Promise<string | undefined> {
  try {
    let current = id
    for (let i = 0; i < 5; i++) {
      const r = await prisma.jobRedirect.findUnique({ where: { fromId: current } })
      if (!r) return current === id ? undefined : current
      current = r.toId
    }
    return current
  } catch {
    return undefined
  }
}
