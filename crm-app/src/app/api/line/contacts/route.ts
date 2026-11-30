export const dynamic = 'force-dynamic'
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { prisma } from '@/lib/prisma'
import { LINE_CONTACT_STATUS } from '@/lib/line'

/**
 * GET /api/line/contacts
 *   ?unlinked=1 … 顧客と紐づいていない LINE 友だち（手動紐づけの候補）。直近メッセージが新しい順
 *   （指定なし）  … 全件
 *
 * 顧客詳細画面の「LINE を紐づける」で候補一覧として使う。
 */
export async function GET(req: NextRequest) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const unlinked = req.nextUrl.searchParams.get('unlinked') === '1'
  const contacts = await prisma.lineContact.findMany({
    where: unlinked ? { customerId: null, status: { not: LINE_CONTACT_STATUS.blocked } } : undefined,
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { followedAt: 'desc' }],
    take: 200,
    select: {
      lineUserId: true, displayName: true, customerId: true, status: true, note: true,
      lastMessage: true, lastMessageAt: true, followedAt: true, linkedAt: true,
    },
  })
  return Response.json(contacts)
}
