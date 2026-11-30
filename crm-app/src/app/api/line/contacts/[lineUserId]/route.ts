export const dynamic = 'force-dynamic'
import { type NextRequest } from 'next/server'
import { getAppSession } from '@/lib/session'
import { prisma } from '@/lib/prisma'
import { LINE_MESSAGES, linkLineContact, pushText, unlinkLineContact } from '@/lib/line'

/**
 * PATCH /api/line/contacts/[lineUserId]
 *   body: { customerId: string }  … この LINE 友だちを顧客に手動で紐づける（紐づけ完了を LINE にプッシュ通知）
 *   body: { customerId: null }    … 紐づけを解除する
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ lineUserId: string }> }
) {
  const session = await getAppSession()
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { lineUserId } = await params
  const operator = session.user?.name || session.user?.email || 'CRM'

  try {
    const body = await request.json()
    const contact = await prisma.lineContact.findUnique({ where: { lineUserId } })
    if (!contact) return Response.json({ error: 'Not found' }, { status: 404 })

    if (body.customerId === null || body.customerId === '') {
      await unlinkLineContact(lineUserId, `${operator} が紐づけを解除`)
      return Response.json({ ok: true, linked: false })
    }

    const customerId = String(body.customerId || '')
    const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true } })
    if (!customer) return Response.json({ error: 'customer not found' }, { status: 404 })

    const outcome = await linkLineContact(lineUserId, customer.id, `${operator} が手動で紐づけ`)
    if (!outcome.ok) return Response.json({ error: outcome.reason }, { status: 409 })

    // 手動紐づけは候補者側に返信トークンが無いのでプッシュで通知（公式アカウントの配信数を1通消費）
    const notified = body.notify === false ? false : await pushText(lineUserId, LINE_MESSAGES.linked(customer.name))
    return Response.json({ ok: true, linked: true, notified })
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Failed to update line contact' }, { status: 500 })
  }
}
