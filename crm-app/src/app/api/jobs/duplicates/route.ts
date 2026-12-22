export const dynamic = 'force-dynamic'
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { findDuplicateJobs, findJobsByUrl, mergeDuplicateJobs, type MergeRequestGroup } from '@/lib/jobDedupe'

// 求人マスタの重複
//
// GET  /api/jobs/duplicates            … 重複グループの一覧（確実な重複＝自動統合可 / 要確認）。DBは変更しない
// GET  /api/jobs/duplicates?url=<URL>  … そのURLと同じ案件として登録済みの求人（取込時の重複チェック）
//                                        &exclude=<求人ID> で編集中の求人自身を除く
// POST /api/jobs/duplicates            … body: { groups: [{ keeperId, ids }] } を統合する
//                                        （実行直前に取り直し、確実な重複として残っているものだけ統合する）
export async function GET(request: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const params = request.nextUrl.searchParams
    const url = params.get('url')
    if (url) {
      const jobs = await findJobsByUrl(url, params.get('exclude') ?? undefined)
      return Response.json({ jobs })
    }
    const groups = await findDuplicateJobs()
    return Response.json({ groups })
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to find duplicate jobs' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json().catch(() => ({}))
    const groups: unknown = body?.groups
    const valid =
      Array.isArray(groups) &&
      groups.every(
        (g): g is MergeRequestGroup =>
          !!g && typeof g === 'object' && typeof g.keeperId === 'string' &&
          Array.isArray(g.ids) && g.ids.every((id: unknown) => typeof id === 'string'),
      )
    if (!valid) return Response.json({ error: 'groups を指定してください' }, { status: 400 })
    const result = await mergeDuplicateJobs(groups)
    return Response.json(result)
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to merge duplicate jobs' }, { status: 500 })
  }
}
