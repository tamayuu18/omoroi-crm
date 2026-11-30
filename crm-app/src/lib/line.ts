import crypto from 'crypto'
import { prisma } from '@/lib/prisma'

/**
 * 公式LINE（Messaging API）連携の共通処理。
 * 外部ライブラリ不要 — 署名検証は Node 標準の crypto、送信は fetch で REST API を直接叩く。
 *
 * 必要な環境変数:
 *   LINE_CHANNEL_SECRET        … Messaging API チャネルの「チャネルシークレット」（Webhook 署名検証に使う）
 *   LINE_CHANNEL_ACCESS_TOKEN  … 「チャネルアクセストークン（長期）」（返信・プッシュ・プロフィール取得に使う）
 *
 * 紐づけの流れ（docs/line-integration.md 参照）:
 *   1. 友だち追加（follow）→ LineContact を作り、「氏名と電話番号を送ってください」と返信
 *   2. 候補者がテキストで「山田 太郎 09012345678」のように送る
 *   3. 電話番号で顧客を照合（氏名は同姓同名・誤送信の確認用）→ 一致すれば自動で紐づけ
 *   4. 一致しない／複数一致／氏名が合わないときは「要確認」にして CA が顧客詳細画面から手動で紐づける
 */

export const LINE_API = 'https://api.line.me/v2/bot'

/** LineContact.status の値 */
export const LINE_CONTACT_STATUS = {
  pending: '未紐づけ',    // 友だち追加済みだが、まだ照合できる情報が来ていない
  review: '要確認',       // 情報は来たが自動では紐づけられなかった（CA の手動対応待ち）
  linked: '紐づけ済',
  blocked: 'ブロック',    // 友だち解除（ブロック）された。customerId は残す
} as const

/** 候補者への案内文（返信メッセージ。Reply API は無料枠に影響しない） */
export const LINE_MESSAGES = {
  greeting:
    '友だち追加ありがとうございます。\n' +
    '担当者との連絡用に、ご本人確認をさせてください。\n\n' +
    '「お名前（フルネーム）」と「お電話番号」を1通のメッセージで送信してください。\n\n' +
    '例）山田 太郎 09012345678',
  needPhone:
    'ありがとうございます。ご本人確認のため、お名前と一緒にお電話番号も送信してください。\n\n' +
    '例）山田 太郎 09012345678',
  needText:
    'ご本人確認のため、「お名前（フルネーム）」と「お電話番号」をテキストで送信してください。\n\n' +
    '例）山田 太郎 09012345678',
  linked: (name: string) =>
    `${name}様、ご登録を確認しました。ありがとうございます。\n` +
    '今後はこちらのLINEでも担当者からご連絡いたします。',
  review:
    'ありがとうございます。いただいた内容を担当者が確認し、改めてご連絡いたします。',
  alreadyLinked: 'すでにご登録いただいています。ご用件があればこちらにメッセージをお送りください。',
} as const

// ---------------------------------------------------------------------------
// 署名検証・API 呼び出し
// ---------------------------------------------------------------------------

/** Webhook の X-Line-Signature を検証する（チャネルシークレットで本文の HMAC-SHA256 → base64） */
export function verifyLineSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.LINE_CHANNEL_SECRET
  if (!secret || !signature) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('base64')
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function isLineConfigured(): boolean {
  return Boolean(process.env.LINE_CHANNEL_SECRET)
}

function accessToken(): string | null {
  return process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || null
}

async function lineFetch(path: string, init: RequestInit): Promise<Response | null> {
  const token = accessToken()
  if (!token) {
    console.warn('[line] LINE_CHANNEL_ACCESS_TOKEN が未設定のため送信をスキップしました:', path)
    return null
  }
  const res = await fetch(`${LINE_API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers || {}) },
  })
  if (!res.ok) {
    console.error(`[line] ${path} failed: ${res.status} ${await res.text().catch(() => '')}`)
  }
  return res
}

export type LineTextMessage = { type: 'text'; text: string }

/** 受信イベントへの返信（replyToken は1回・短時間のみ有効） */
export async function replyText(replyToken: string, text: string): Promise<void> {
  if (!replyToken) return
  await lineFetch('/message/reply', {
    method: 'POST',
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] satisfies LineTextMessage[] }),
  })
}

/** 任意のタイミングでの送信（公式アカウントの月間メッセージ数を消費する） */
export async function pushText(lineUserId: string, text: string): Promise<boolean> {
  const res = await lineFetch('/message/push', {
    method: 'POST',
    body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text }] satisfies LineTextMessage[] }),
  })
  return Boolean(res?.ok)
}

/** 表示名の取得（ブロック中などは取れないので null） */
export async function getLineDisplayName(lineUserId: string): Promise<string | null> {
  const res = await lineFetch(`/profile/${encodeURIComponent(lineUserId)}`, { method: 'GET' })
  if (!res?.ok) return null
  const data = (await res.json().catch(() => null)) as { displayName?: unknown } | null
  return typeof data?.displayName === 'string' ? data.displayName : null
}

// ---------------------------------------------------------------------------
// 候補者が送ってきたテキストから「氏名」「電話番号」を取り出す
// ---------------------------------------------------------------------------

/** 全角英数字・全角ハイフン類を半角へ */
function toHalfWidth(s: string): string {
  return s
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－‐‑–—ー―]/g, '-')
}

/** 電話番号っぽい部分（0 始まり 10〜11 桁、区切りはハイフン・空白・括弧可） */
const PHONE_RE = /(?:\(?0\d{1,4}\)?[-\s]?\d{1,4}[-\s]?\d{3,4})/g

/** テキストに含まれる文言のうち、氏名ではない定型句 */
const NAME_NOISE_RE =
  /(お?名前|氏名|お?電話(番号)?|TEL|tel|携帯(番号)?|番号|です|と申します|といいます|と言います|申します|よろしくお願い(いた)?します|お願いします|はじめまして|初めまして|こんにちは|こんばんは|おはようございます|ありがとうございます|フルネーム|本名|登録|よろしく|[:：、。,.!！?？「」『』()（）\[\]【】])/g

export type ParsedIdentity = { name: string; phone: string }

/**
 * 「山田 太郎 09012345678」「山田太郎です 090-1234-5678」「名前：山田太郎\n電話：09012345678」などから
 * 氏名と電話番号（数字のみ）を取り出す。見つからない項目は ''。
 */
export function parseIdentityText(text: string): ParsedIdentity {
  const half = toHalfWidth(text || '')

  let phone = ''
  const candidates = half.match(PHONE_RE) || []
  for (const c of candidates) {
    const digits = c.replace(/[^0-9]/g, '')
    if (digits.length === 10 || digits.length === 11) { phone = digits; break }
  }

  let rest = half
  for (const c of candidates) rest = rest.replace(c, ' ')
  rest = rest
    .replace(/[0-9]+/g, ' ')
    .replace(NAME_NOISE_RE, ' ')
    .replace(/[　\s]+/g, ' ')
    .trim()

  // 残った語のうち、長すぎるもの（文章）は氏名として扱わない
  const name = rest.length > 0 && rest.length <= 30 ? rest : ''
  return { name, phone }
}

/** 氏名の比較用（空白・記号を除いて小文字化） */
export function normalizeName(s: string): string {
  return (s || '')
    .replace(/[　\s]+/g, '')
    .replace(/[・･.,、。‐\-−ー―–—]/g, '')
    .toLowerCase()
}

/** 氏名が一致とみなせるか（表記ゆれを吸収。どちらかが空なら判定できないので true） */
export function namesLooselyMatch(a: string, b: string): boolean {
  const x = normalizeName(a)
  const y = normalizeName(b)
  if (!x || !y) return true
  if (x === y) return true
  // 「山田」とフルネーム「山田太郎」のように片方が姓だけのケースを許容（2文字以上）
  return (x.length >= 2 && y.startsWith(x)) || (y.length >= 2 && x.startsWith(y))
}

// ---------------------------------------------------------------------------
// 顧客照合
// ---------------------------------------------------------------------------

export type LinkCandidate = { id: string; name: string; ca: string | null; phone: string | null }

/** 電話番号（数字のみ）で顧客を探す。Customer.phone のハイフン等は無視して比較する */
export async function findCustomersByPhone(phoneDigits: string): Promise<LinkCandidate[]> {
  if (!phoneDigits) return []
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Customer"
    WHERE regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g') = ${phoneDigits}
    ORDER BY "registeredAt" DESC
    LIMIT 10`
  if (rows.length === 0) return []
  return prisma.customer.findMany({
    where: { id: { in: rows.map((r) => r.id) } },
    select: { id: true, name: true, ca: true, phone: true },
  })
}

export type MatchResult =
  | { kind: 'linked'; customer: LinkCandidate }
  | { kind: 'review'; note: string; candidates: LinkCandidate[] }
  | { kind: 'needPhone' }

/**
 * 候補者のメッセージから顧客を特定する。
 * 自動で紐づけるのは「電話番号が1人に一致し、氏名が矛盾しない」場合だけ。
 * それ以外は要確認にして CA が判断する（誤って別人に紐づけるより安全側）。
 */
export async function matchCustomerForLine(text: string): Promise<MatchResult> {
  const { name, phone } = parseIdentityText(text)
  if (!phone) return { kind: 'needPhone' }

  const byPhone = await findCustomersByPhone(phone)
  if (byPhone.length === 0) {
    return {
      kind: 'review',
      note: `電話番号 ${phone} に一致する顧客がいません${name ? `（送信された氏名: ${name}）` : ''}`,
      candidates: [],
    }
  }

  const nameMatched = name ? byPhone.filter((c) => namesLooselyMatch(c.name, name)) : byPhone
  if (nameMatched.length === 1) {
    return { kind: 'linked', customer: nameMatched[0] }
  }
  if (nameMatched.length === 0) {
    return {
      kind: 'review',
      note: `電話番号は一致しましたが氏名が合いません（CRM: ${byPhone.map((c) => c.name).join(' / ')} ／ LINE: ${name}）`,
      candidates: byPhone,
    }
  }
  return {
    kind: 'review',
    note: `電話番号 ${phone} に一致する顧客が複数います（${nameMatched.map((c) => c.name).join(' / ')}）`,
    candidates: nameMatched,
  }
}

// ---------------------------------------------------------------------------
// 紐づけの確定・解除（Webhook の自動紐づけと、画面からの手動紐づけの両方が使う）
// ---------------------------------------------------------------------------

export type LinkOutcome = { ok: true } | { ok: false; reason: string }

/**
 * LINE ユーザーと顧客を紐づける。
 * 顧客側が既に別の LINE と紐づいている場合は失敗を返す（1顧客 = 1 LINE）。
 */
export async function linkLineContact(lineUserId: string, customerId: string, note?: string): Promise<LinkOutcome> {
  const other = await prisma.lineContact.findUnique({ where: { customerId }, select: { lineUserId: true } })
  if (other && other.lineUserId !== lineUserId) {
    return { ok: false, reason: 'この顧客は別の LINE アカウントと紐づけ済みです。先に解除してください。' }
  }
  await prisma.lineContact.upsert({
    where: { lineUserId },
    create: {
      lineUserId,
      customerId,
      status: LINE_CONTACT_STATUS.linked,
      note: note ?? null,
      linkedAt: new Date(),
    },
    update: {
      customerId,
      status: LINE_CONTACT_STATUS.linked,
      note: note ?? null,
      linkedAt: new Date(),
    },
  })
  return { ok: true }
}

export async function unlinkLineContact(lineUserId: string, note?: string): Promise<void> {
  await prisma.lineContact.update({
    where: { lineUserId },
    data: { customerId: null, status: LINE_CONTACT_STATUS.review, linkedAt: null, note: note ?? '手動で紐づけを解除' },
  })
}
