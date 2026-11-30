import { prisma } from '@/lib/prisma'
import { updateCustomer } from '@/lib/db'
import { normalizeCa } from '@/lib/ca'
import {
  PHASE_PIPELINE_ORDER,
  PHASE_AUTO_LOCKED,
  PHASE_AUTO_SIDE,
  PHASE_DEFINITIONS,
} from '@/lib/constants'

/**
 * 議事録・LINEメッセージの内容から顧客のフェーズ（Customer.status）を推定し、
 * ガードレール付きで自動更新する。
 *
 * ガードレール（docs/phase-auto-update.md 参照）:
 *   - 進める方向（PHASE_PIPELINE_ORDER の並び順で前へ）にしか変更しない。後戻りはしない
 *   - 辞退・失注・入社済み（PHASE_AUTO_LOCKED）には自動で入れないし、そこからも動かさない
 *   - 不通・面談キャンセル・リスケ調整中・長期フォロー（PHASE_AUTO_SIDE）へは自動で入れない
 *   - AIの確信度が「high」のときだけ適用する
 *   - 変更したときは対応履歴に「ステータス自動更新」として理由つきで残す
 *   - 環境変数 PHASE_AUTO_UPDATE=0 で全体を無効化できる
 */

export type PhaseSource = '議事録' | 'LINE'

export type PhaseSuggestion = {
  status: string          // 推定したステータス。変更すべき根拠が無ければ '変更なし'
  confidence: 'high' | 'medium' | 'low'
  reason: string
}

export type PhaseOutcome = {
  applied: boolean
  from: string
  to?: string
  suggestion?: PhaseSuggestion
  reason: string          // 適用しなかった理由 / 適用した根拠（ログ・cron応答用）
}

// 議事録生成と同じ設定を使う（モデルは環境変数で差し替え可能）
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5'
const MAX_INPUT_CHARS = 20000

export function isPhaseAutoUpdateEnabled(): boolean {
  return process.env.PHASE_AUTO_UPDATE !== '0' && Boolean(process.env.ANTHROPIC_API_KEY)
}

function pipelineIndex(status: string): number {
  return PHASE_PIPELINE_ORDER.indexOf(status)
}

/**
 * 現在のステータスから提案ステータスへの自動変更を許可するか。
 * 許可しない場合はその理由を返す。
 */
export function canAutoAdvance(current: string, next: string): { ok: boolean; reason: string } {
  if (!next || next === '変更なし') return { ok: false, reason: '変更すべき根拠なし' }
  if (next === current) return { ok: false, reason: '現在と同じステータス' }
  if (PHASE_AUTO_LOCKED.includes(current)) return { ok: false, reason: `「${current}」は自動更新の対象外（人が判断）` }
  if (PHASE_AUTO_LOCKED.includes(next) || PHASE_AUTO_SIDE.includes(next)) {
    return { ok: false, reason: `「${next}」への変更は自動では行わない（人が判断）` }
  }
  const toIdx = pipelineIndex(next)
  if (toIdx < 0) return { ok: false, reason: `「${next}」は自動更新で設定できるステータスではない` }
  const fromIdx = pipelineIndex(current)
  if (fromIdx >= 0 && toIdx <= fromIdx) {
    return { ok: false, reason: `「${current}」→「${next}」は後戻りになるため自動では変更しない` }
  }
  return { ok: true, reason: '' }
}

/* ------------------------------------------------------------------ *
 * AI による推定
 * ------------------------------------------------------------------ */

function buildSystemPrompt(): string {
  const defs = PHASE_PIPELINE_ORDER.map((s) => `- ${s}: ${PHASE_DEFINITIONS[s] || ''}`).join('\n')
  return [
    'あなたは人材紹介会社のCRMで、求職者の「フェーズ（ステータス）」を判定する担当です。',
    '渡された記録（面談の議事録、または求職者からのLINEメッセージ）を読み、現在のステータスから進めるべきステータスがあれば答えてください。',
    '',
    '# ステータスの一覧（選考の進行順。この中からのみ選ぶ）',
    defs,
    '',
    '# 判定ルール',
    '1. 記録に「すでに起きた事実」として明記されていることだけを根拠にする。予定・希望・可能性（「応募したい」「内定が出るかも」）は根拠にしない。',
    '   ただし「面接の日程が確定した」は事実なので「一次面接予定」「最終面接予定」の根拠になる。',
    '2. 複数の事実があれば、進行順で最も進んだステータスを選ぶ。',
    '3. 現在のステータスより後ろ（進んだ）側にしか動かさない。後戻りさせる必要があると思っても「変更なし」にする。',
    '4. 辞退・失注・入社済み・不通・キャンセル・長期フォローといった離脱系・停止系の判断は人が行う。該当しそうでも「変更なし」にし、reason に事情を書く。',
    '5. 根拠が弱い、または解釈が分かれる場合は confidence を "medium" か "low" にする。"high" は、記録の文言だけで誰が読んでも同じ結論になる場合に限る。',
    '6. LINEメッセージは短く文脈が無いことが多い。求人への応募・面接日の確定・内定・承諾など、メッセージ単体で明確に分かる場合だけ "high" にする。',
    '',
    '# 出力形式',
    '次のJSONだけを出力する（前置き・説明文・コードブロック記号は不要）:',
    '{"status": "ステータス名または変更なし", "confidence": "high|medium|low", "reason": "根拠となった記録中の記述を1〜2文で"}',
  ].join('\n')
}

/** 記録の内容から次のステータスを推定する（適用はしない） */
export async function inferPhase(opts: {
  currentStatus: string
  source: PhaseSource
  text: string
  context?: string
}): Promise<PhaseSuggestion> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY が未設定です')

  const text = opts.text.length > MAX_INPUT_CHARS ? opts.text.slice(0, MAX_INPUT_CHARS) : opts.text
  const user = [
    `現在のステータス: ${opts.currentStatus}`,
    `記録の種類: ${opts.source === 'LINE' ? '求職者からのLINEメッセージ（1通）' : '面談の議事録'}`,
    ...(opts.context ? [`補足: ${opts.context}`] : []),
    '',
    `--- 記録ここから ---`,
    text,
    `--- 記録ここまで ---`,
  ].join('\n')

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 400,
      system: buildSystemPrompt(),
      messages: [{ role: 'user', content: user }],
    }),
  })
  if (!res.ok) {
    throw new Error(`Anthropic API error: ${res.status} ${await res.text()}`)
  }
  const data = (await res.json()) as { content?: { type?: string; text?: string }[] }
  const out = (data.content || [])
    .filter((b) => b?.type === 'text')
    .map((b) => b.text || '')
    .join('')
    .trim()
  return parseSuggestion(out)
}

/** AI応答から JSON を取り出す。崩れていても落とさず「変更なし」にする */
export function parseSuggestion(out: string): PhaseSuggestion {
  const m = out.match(/\{[\s\S]*\}/)
  if (!m) return { status: '変更なし', confidence: 'low', reason: `応答を解釈できませんでした: ${out.slice(0, 120)}` }
  try {
    const j = JSON.parse(m[0]) as { status?: unknown; confidence?: unknown; reason?: unknown }
    const status = typeof j.status === 'string' ? j.status.trim() : '変更なし'
    const c = typeof j.confidence === 'string' ? j.confidence.toLowerCase() : 'low'
    const confidence: PhaseSuggestion['confidence'] = c === 'high' ? 'high' : c === 'medium' ? 'medium' : 'low'
    const reason = typeof j.reason === 'string' ? j.reason.trim() : ''
    return { status: status || '変更なし', confidence, reason }
  } catch {
    return { status: '変更なし', confidence: 'low', reason: `応答を解釈できませんでした: ${out.slice(0, 120)}` }
  }
}

/* ------------------------------------------------------------------ *
 * 適用
 * ------------------------------------------------------------------ */

/**
 * 記録の内容からフェーズを推定し、ガードレールを通ったときだけ顧客ステータスを更新する。
 * 失敗しても例外は投げず、結果を返すだけ（議事録やLINEの記録自体は止めない）。
 */
export async function applyPhaseFromText(opts: {
  customerId: string
  source: PhaseSource
  text: string
  context?: string
}): Promise<PhaseOutcome> {
  const customer = await prisma.customer.findUnique({
    where: { id: opts.customerId },
    select: { id: true, name: true, ca: true, status: true },
  })
  if (!customer) return { applied: false, from: '', reason: '顧客が見つかりません' }
  const from = customer.status

  if (!isPhaseAutoUpdateEnabled()) {
    return { applied: false, from, reason: 'フェーズ自動更新は無効（PHASE_AUTO_UPDATE=0 または ANTHROPIC_API_KEY 未設定）' }
  }
  if (PHASE_AUTO_LOCKED.includes(from)) {
    return { applied: false, from, reason: `「${from}」は自動更新の対象外` }
  }

  let suggestion: PhaseSuggestion
  try {
    suggestion = await inferPhase({ currentStatus: from, source: opts.source, text: opts.text, context: opts.context })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[phaseInference] 推定に失敗:', msg)
    return { applied: false, from, reason: `推定に失敗: ${msg.slice(0, 200)}` }
  }

  const gate = canAutoAdvance(from, suggestion.status)
  if (!gate.ok) return { applied: false, from, suggestion, reason: gate.reason }
  if (suggestion.confidence !== 'high') {
    return { applied: false, from, suggestion, reason: `確信度が ${suggestion.confidence} のため適用せず（候補: ${suggestion.status}）` }
  }

  const to = suggestion.status
  // updateCustomer を通すことで、面談実施後のステータスに進んだ際の面談レコード同期（KPI用）も行われる
  await updateCustomer(customer.id, { status: to, lastContact: new Date() })
  await prisma.history.create({
    data: {
      customerId: customer.id,
      name: customer.name,
      ca: normalizeCa(customer.ca || ''),
      date: new Date(),
      type: 'ステータス自動更新',
      result: `${from} → ${to}`,
      content: `${opts.source}の内容からステータスを「${from}」→「${to}」に自動更新しました。\n根拠: ${suggestion.reason || '（記載なし）'}`,
      createdBy: opts.source === 'LINE' ? 'LINE自動連携' : 'Notta自動連携',
    },
  })
  return { applied: true, from, to, suggestion, reason: suggestion.reason }
}
