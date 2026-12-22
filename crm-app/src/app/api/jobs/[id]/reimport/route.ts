export const dynamic = 'force-dynamic'
export const maxDuration = 60 // 秒（求人票の取得に最大12秒かかる）
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { getJobById, updateJob } from '@/lib/db'
import { scrapeJob, detectSource } from '@/lib/jobScrape'
import { buildReimportPatch } from '@/lib/jobReimport'

// 登録済み求人を元求人票URLから取り直し、求人詳細・条件を最新の取込内容で丸ごと置き換える。
// 企業名・職種・メモは変えない。空欄の勤務地・年収・雇用形態・手数料率だけ埋める。
export async function POST(
  _req: NextRequest,
  ctx: RouteContext<'/api/jobs/[id]/reimport'>
) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await ctx.params
  try {
    const job = await getJobById(id)
    if (!job) return Response.json({ error: 'Not found' }, { status: 404 })
    if (!job.sourceUrl) return Response.json({ error: '元求人票URLが登録されていません' }, { status: 422 })
    if (detectSource(job.sourceUrl) === 'manual') {
      return Response.json({ error: '自動取得に対応していないURLです（サーカス / ジョビンズ / jobuddy のみ）' }, { status: 422 })
    }

    const draft = await scrapeJob(job.sourceUrl)
    if (!(draft.company || draft.title) || !draft.detail) {
      const dbg = draft._debug
      const reason = dbg?.error ?? (dbg?.status ? `HTTP ${dbg.status}` : '求人票を読み取れませんでした')
      return Response.json({ error: `取得できませんでした（${reason}）` }, { status: 502 })
    }

    const patch = buildReimportPatch(job, draft)
    const updated = Object.keys(patch).length ? await updateJob(id, patch) : job
    return Response.json({ job: updated, changed: Object.keys(patch) })
  } catch (e) {
    console.error('reimport failed', e)
    return Response.json({ error: '再取込に失敗しました' }, { status: 500 })
  }
}
