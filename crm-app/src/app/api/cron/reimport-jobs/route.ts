import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { reimportJob } from '@/lib/jobReimport'
import { getAppSession } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300 // 秒

/**
 * GET /api/cron/reimport-jobs
 *
 * 元求人票URLのある求人（自社求人を除く）を1件ずつ取り直し、求人詳細・条件を最新の取込内容に
 * 置き換える（画面の「URLから全件を再取込」と同じ処理をサーバー側で行う）。
 * 取込ロジックの改善を過去の求人にも反映し、媒体側で更新された記載も追従させるために毎晩実行する。
 *
 * 更新が古い順に処理し、実行時間の上限（maxDuration）が近づいたら残りを次回に持ち越す。
 * ?limit=<件数> で1回に処理する件数を制限できる。?status=募集中 で募集状況を絞れる（既定は全件）。
 *
 * Vercel Cron が Authorization: Bearer <CRON_SECRET> を付けて呼び出します。
 * 手元での動作確認用に ?key=<CRON_SECRET> でも実行できます。
 * CRMにログイン中のユーザーがブラウザでこのURLを開いても実行できる（今すぐ流したいとき用。
 * 処理はサーバー側で進むので、開いたタブを閉じても止まらない）。
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = req.headers.get('authorization') || ''
  const key = req.nextUrl.searchParams.get('key') || ''
  const bySecret = !!secret && (auth === `Bearer ${secret}` || key === secret)
  if (!bySecret && !(await getAppSession())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  const timeBudgetMs = (maxDuration - 20) * 1000 // 1件あたり最大12秒かかるので余裕を持って切り上げる
  const timeLeft = () => timeBudgetMs - (Date.now() - startedAt)
  const limit = Math.max(1, Math.min(500, Number(req.nextUrl.searchParams.get('limit')) || 500))
  const status = req.nextUrl.searchParams.get('status') || undefined

  try {
    const jobs = await prisma.job.findMany({
      where: { sourceUrl: { not: null }, NOT: { source: 'own' }, ...(status ? { status } : {}) },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    })
    let updated = 0, unchanged = 0
    const failed: { id: string; label: string; sourceUrl: string | null; error: string }[] = []
    let processed = 0
    for (const job of jobs) {
      if (timeLeft() < 15000) break
      processed++
      const label = `${job.company} / ${job.title}`
      try {
        const r = await reimportJob(job)
        if (!r.ok) failed.push({ id: job.id, label, sourceUrl: job.sourceUrl, error: r.error })
        else if (r.changed.length) updated++
        else unchanged++
      } catch (e) {
        failed.push({ id: job.id, label, sourceUrl: job.sourceUrl, error: e instanceof Error ? e.message : String(e) })
      }
    }
    const result = {
      status: processed < jobs.length ? 'partial' : 'ok',
      targets: jobs.length, processed, updated, unchanged, failed,
      remaining: jobs.length - processed,
      elapsedMs: Date.now() - startedAt,
    }
    console.log('reimport-jobs cron:', JSON.stringify(result))
    return NextResponse.json(result)
  } catch (e) {
    console.error('reimport-jobs cron error:', e)
    return NextResponse.json({ error: String(e) }, { status: 500 })
  }
}
