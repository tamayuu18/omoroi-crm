import { NextRequest, NextResponse, after } from 'next/server'
import { prisma } from '@/lib/prisma'
import { normalizeCa } from '@/lib/ca'
import { applyPhaseFromText } from '@/lib/phaseInference'
import {
  LINE_CONTACT_STATUS,
  LINE_MESSAGES,
  getLineDisplayName,
  isLineConfigured,
  linkLineContact,
  matchCustomerForLine,
  replyText,
  verifyLineSignature,
} from '@/lib/line'

export const dynamic = 'force-dynamic'

// Webhook イベントのうち、この連携が参照する項目だけの型（LINE Messaging API の webhook event objects）
type LineWebhookEvent = {
  type?: string
  replyToken?: string
  source?: { type?: string; userId?: string }
  message?: LineWebhookMessage
}
type LineWebhookMessage = { type?: string; text?: string }

/**
 * POST /api/line/webhook
 *
 * LINE Messaging API の Webhook。LINE Developers コンソールの Webhook URL に
 * https://<このアプリのドメイン>/api/line/webhook を設定する。
 *
 * 認証は X-Line-Signature（チャネルシークレットによる HMAC）。INGEST_SECRET は使わない。
 * LINE 側は 1 秒程度で 200 が返らないと再送するため、処理は軽く保ち、失敗しても 200 を返す。
 *
 * 扱うイベント:
 *   follow   … 友だち追加。LineContact を作成し、氏名＋電話番号の送信を案内する
 *   unfollow … ブロック。status をブロックにする（紐づけ自体は残す）
 *   message  … 未紐づけなら氏名＋電話番号として解釈して顧客と照合。
 *               紐づけ済みなら対応履歴（type: LINE）に記録し、内容からフェーズを自動更新する
 */
export async function POST(req: NextRequest) {
  if (!isLineConfigured()) {
    return NextResponse.json({ error: 'LINE_CHANNEL_SECRET が未設定です' }, { status: 500 })
  }

  const rawBody = await req.text()
  if (!verifyLineSignature(rawBody, req.headers.get('x-line-signature'))) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { events?: unknown }
  try { body = JSON.parse(rawBody) } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const events = (Array.isArray(body?.events) ? body.events : []) as LineWebhookEvent[]
  // コンソールの「検証」ボタンは events が空で届く。200 を返せばよい
  if (events.length === 0) return NextResponse.json({ status: 'ok', handled: 0 })

  let handled = 0
  for (const ev of events) {
    try {
      await handleEvent(ev)
      handled++
    } catch (e) {
      console.error('[line/webhook] event failed:', ev?.type, e)
    }
  }
  return NextResponse.json({ status: 'ok', handled })
}

async function handleEvent(ev: LineWebhookEvent) {
  const lineUserId: string | undefined = ev?.source?.type === 'user' ? ev.source.userId : undefined
  if (!lineUserId) return // グループ・ルームからのイベントは対象外
  const replyToken: string = ev.replyToken || ''

  switch (ev.type) {
    case 'follow':
      return onFollow(lineUserId, replyToken)
    case 'unfollow':
      return onUnfollow(lineUserId)
    case 'message':
      return onMessage(lineUserId, replyToken, ev.message ?? {})
    default:
      return
  }
}

async function onFollow(lineUserId: string, replyToken: string) {
  const displayName = await getLineDisplayName(lineUserId)
  const existing = await prisma.lineContact.findUnique({ where: { lineUserId } })

  if (existing?.customerId) {
    // ブロック解除・再追加。紐づけはそのまま生かす
    await prisma.lineContact.update({
      where: { lineUserId },
      data: { status: LINE_CONTACT_STATUS.linked, displayName: displayName ?? existing.displayName, followedAt: new Date() },
    })
    await replyText(replyToken, LINE_MESSAGES.alreadyLinked)
    return
  }

  // 友だち追加の直後だけ本人確認の案内を送る（promptedAt / promptCount に記録）
  const now = new Date()
  await prisma.lineContact.upsert({
    where: { lineUserId },
    create: { lineUserId, displayName, status: LINE_CONTACT_STATUS.pending, promptedAt: now, promptCount: 1 },
    update: {
      displayName: displayName ?? undefined,
      status: LINE_CONTACT_STATUS.pending,
      followedAt: now,
      promptedAt: now,
      promptCount: { increment: 1 },
    },
  })
  await replyText(replyToken, LINE_MESSAGES.greeting)
}

// 本人確認の案内を送る上限回数（友だち追加時の1回 ＋ 電話番号なしの返信への催促1回）。
// これを超えたら自動返信はせず、CA が顧客詳細から手動で紐づける。
const MAX_VERIFY_PROMPTS = 2

async function onUnfollow(lineUserId: string) {
  await prisma.lineContact.upsert({
    where: { lineUserId },
    create: { lineUserId, status: LINE_CONTACT_STATUS.blocked },
    update: { status: LINE_CONTACT_STATUS.blocked },
  })
}

async function onMessage(lineUserId: string, replyToken: string, message: LineWebhookMessage) {
  const isText = message.type === 'text' && typeof message.text === 'string'
  const text: string = isText ? (message.text as string).trim() : `（${message.type || '不明'}メッセージ）`
  const now = new Date()

  // follow を取りこぼしていても（Webhook 設定前からの友だちなど）ここで作る。
  // この場合は本人確認の案内を送っていないので、以降も自動返信はしない（会話に割り込まない）。
  let contact = await prisma.lineContact.findUnique({ where: { lineUserId } })
  if (!contact) {
    const displayName = await getLineDisplayName(lineUserId)
    contact = await prisma.lineContact.create({
      data: {
        lineUserId, displayName, status: LINE_CONTACT_STATUS.pending,
        lastMessage: text, lastMessageAt: now,
        note: 'Webhook設定前からの友だち（案内は未送信。顧客詳細から手動で紐づけてください）',
      },
    })
  } else {
    contact = await prisma.lineContact.update({
      where: { lineUserId },
      data: {
        lastMessage: text,
        lastMessageAt: now,
        // ブロック中に来ることは無いが、状態が古いまま残っていたら復帰扱いにする
        ...(contact.status === LINE_CONTACT_STATUS.blocked
          ? { status: contact.customerId ? LINE_CONTACT_STATUS.linked : LINE_CONTACT_STATUS.pending }
          : {}),
      },
    })
  }

  // 紐づけ済みの顧客からのメッセージは対応履歴に記録する（自動返信はしない）
  if (contact.customerId) {
    await recordLinkedMessage(contact.customerId, text, isText)
    return
  }

  // 自動返信してよいのは「友だち追加時に案内を送った相手」に対して、上限回数までだけ。
  // Webhook 設定前からの友だちや、すでに催促済みの相手には何も返さず、記録だけ残す。
  const canPrompt = contact.promptedAt !== null && contact.promptCount < MAX_VERIFY_PROMPTS
  const prompt = async (message: string, note: string) => {
    await prisma.lineContact.update({
      where: { lineUserId },
      data: { status: LINE_CONTACT_STATUS.pending, note, promptedAt: now, promptCount: { increment: 1 } },
    })
    await replyText(replyToken, message)
  }

  if (!isText) {
    if (canPrompt) await prompt(LINE_MESSAGES.needText, 'テキスト以外のメッセージを受信（案内を再送）')
    return
  }

  const result = await matchCustomerForLine(text)

  if (result.kind === 'needPhone') {
    // 電話番号が無い＝本人確認の返信ではなく、ふつうの会話の可能性が高い。
    // 案内直後の相手にだけ1回催促し、それ以外は黙って記録だけにする。
    if (canPrompt) {
      await prompt(LINE_MESSAGES.needPhone, '電話番号が含まれていないメッセージを受信（案内を再送）')
    }
    return
  }

  if (result.kind === 'linked') {
    const outcome = await linkLineContact(lineUserId, result.customer.id, '氏名＋電話番号の送信により自動で紐づけ')
    if (outcome.ok) {
      await replyText(replyToken, LINE_MESSAGES.linked(result.customer.name))
      return
    }
    // 顧客が既に別 LINE と紐づいている → 要確認へ
    await prisma.lineContact.update({
      where: { lineUserId },
      data: { status: LINE_CONTACT_STATUS.review, note: `${result.customer.name} は別の LINE と紐づけ済み（${outcome.reason}）` },
    })
    await replyText(replyToken, LINE_MESSAGES.review)
    return
  }

  // review
  await prisma.lineContact.update({
    where: { lineUserId },
    data: { status: LINE_CONTACT_STATUS.review, note: result.note },
  })
  await replyText(replyToken, LINE_MESSAGES.review)
}

/**
 * 紐づけ済み顧客からの受信メッセージを対応履歴に残し、最終対応日を更新する。
 * フェーズの推定（AI呼び出し）は LINE への応答を返したあとに after() で実行する。
 * LINE は応答が遅いと失敗扱いにするため、Webhook の応答を AI の待ち時間で遅らせない。
 */
async function recordLinkedMessage(customerId: string, text: string, isText: boolean) {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, name: true, ca: true, nextAction: true },
  })
  if (!customer) return
  const now = new Date()

  await prisma.history.create({
    data: {
      customerId: customer.id,
      name: customer.name,
      ca: normalizeCa(customer.ca || ''),
      date: now,
      type: 'LINE',
      result: '受信',
      content: text,
      createdBy: 'LINE自動連携',
    },
  })
  await prisma.customer.update({ where: { id: customer.id }, data: { lastContact: now } })

  // スタンプ・画像や、ごく短い返事（「はい」「了解です」）はフェーズの根拠にならないので推定しない
  if (!isText || text.length < 6) return
  after(async () => {
    try {
      const outcome = await applyPhaseFromText({
        customerId: customer.id,
        source: 'LINE',
        text,
        context: customer.nextAction ? `CRMに登録されている次回アクション: ${customer.nextAction}` : undefined,
      })
      console.log(`[line/webhook] phase customer=${customer.id} applied=${outcome.applied} ${outcome.applied ? `${outcome.from} → ${outcome.to}` : outcome.reason}`)
    } catch (e) {
      console.error('[line/webhook] phase inference failed:', e)
    }
  })
}
