export const dynamic = 'force-dynamic'
export const maxDuration = 60 // 秒（求人票の取得に最大12秒かかる）
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { getJobById } from '@/lib/db'
import { reimportJob } from '@/lib/jobReimport'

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
    const result = await reimportJob(job)
    if (!result.ok) return Response.json({ error: result.error }, { status: result.status })
    const updated = result.changed.length ? await getJobById(id) : job
    return Response.json({ job: updated, changed: result.changed })
  } catch (e) {
    console.error('reimport failed', e)
    return Response.json({ error: '再取込に失敗しました' }, { status: 500 })
  }
}
