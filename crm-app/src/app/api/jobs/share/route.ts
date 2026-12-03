export const dynamic = 'force-dynamic'
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { isShareConfigured, sharePath } from '@/lib/jobShare'

// 候補者向け求人票の公開リンク（パス）を求人IDごとに返す。
// body: { ids: string[] } → { links: { [jobId]: "/share/jobs/<id>/<token>" } }
// 絶対URLはクライアント側で location.origin を付けて組み立てる。
export async function POST(request: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  if (!isShareConfigured()) {
    return Response.json(
      { error: '公開リンク用の秘密鍵（SHARE_SECRET または NEXTAUTH_SECRET）が設定されていません' },
      { status: 500 },
    )
  }
  try {
    const body = await request.json().catch(() => ({}))
    const ids: unknown = body?.ids
    if (!Array.isArray(ids) || ids.some(x => typeof x !== 'string')) {
      return Response.json({ error: 'ids を指定してください' }, { status: 400 })
    }
    const links: Record<string, string> = {}
    for (const id of ids as string[]) {
      const p = sharePath(id)
      if (p) links[id] = p
    }
    return Response.json({ links })
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to build share links' }, { status: 500 })
  }
}
