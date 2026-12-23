export const dynamic = 'force-dynamic'
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { getJobs, createJob, ensureOwnJobs } from '@/lib/db'
import { findJobsByUrl } from '@/lib/jobDedupe'

export async function GET(request: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const params = request.nextUrl.searchParams
    const status = params.get('status') ?? undefined
    const search = params.get('search') ?? undefined
    const source = params.get('source') ?? undefined
    await ensureOwnJobs()
    const jobs = await getJobs({ status, search, source })
    return Response.json(jobs)
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to fetch jobs' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const { allowDuplicate, ...body } = await request.json()
    if (!body.company || !body.title) {
      return Response.json({ error: '企業名と職種は必須です' }, { status: 400 })
    }
    // 同じ元求人票URLの求人が既にあれば登録せず、既存の求人を返す（画面で「その求人を使う／別の求人として登録」を選ぶ）
    if (body.sourceUrl && !allowDuplicate) {
      const duplicates = await findJobsByUrl(body.sourceUrl)
      if (duplicates.length) {
        return Response.json({ error: '同じ求人票URLの求人が既に登録されています', duplicates }, { status: 409 })
      }
    }
    const job = await createJob(body)
    return Response.json(job, { status: 201 })
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to create job' }, { status: 500 })
  }
}
