/* ------------------------------------------------------------------ *
 * Anthropic Messages API の共通呼び出し
 *
 * 議事録生成（meetingMinutes.ts）とフェーズ推定（phaseInference.ts）が
 * 同じ設定でAPIを呼ぶための薄いラッパー。
 *
 * 使用モデルは環境変数 ANTHROPIC_MODEL で差し替えられる。ただし古いモデルIDは
 * 提供終了（retire）になると API が 404 not_found_error を返し、設定を直すまで
 * 議事録が1件も生成されなくなる。それを避けるため、404 のときはコード既定の
 * モデルで1回だけやり直し、Vercel のログに設定の見直しを促すメッセージを出す。
 * ------------------------------------------------------------------ */

/** コード既定のモデル。ANTHROPIC_MODEL が未設定・無効なときに使う */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5'

/** 環境変数で指定されたモデル（未設定なら既定） */
export const ANTHROPIC_MODEL = (process.env.ANTHROPIC_MODEL || '').trim() || DEFAULT_ANTHROPIC_MODEL

export type AnthropicMessageBlock = { type?: string; text?: string }
export type AnthropicMessageResponse = {
  content?: AnthropicMessageBlock[]
  stop_reason?: string
  model?: string
}

type MessagesBody = {
  max_tokens: number
  system?: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  /**
   * 推論の深さ。現行モデルは既定で「考えてから答える」動作になり、その思考分も
   * max_tokens を消費する。長い文字起こしでは思考だけで上限に達して本文が空に
   * なることがあるため、議事録整形のような定型タスクでは 'low' を指定する。
   */
  output_config?: { effort: 'low' | 'medium' | 'high' }
}

/** 同じ実行の中で何度も同じ警告を出さないためのフラグ */
let warnedInvalidModel = false

async function post(apiKey: string, model: string, body: MessagesBody): Promise<Response> {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model, ...body }),
  })
}

/**
 * Messages API を呼び、レスポンス JSON を返す。
 *
 * - ANTHROPIC_API_KEY が無ければ例外。
 * - 設定モデルが 404（提供終了・ID誤り）なら既定モデルで1回だけ再試行する。
 * - それ以外の失敗は `Anthropic API error: <status> <body>` の例外にする。
 */
export async function anthropicMessages(body: MessagesBody): Promise<AnthropicMessageResponse> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY が未設定です')

  let res = await post(apiKey, ANTHROPIC_MODEL, body)

  if (res.status === 404 && ANTHROPIC_MODEL !== DEFAULT_ANTHROPIC_MODEL) {
    const detail = await res.text()
    if (!warnedInvalidModel) {
      warnedInvalidModel = true
      console.error(
        `[anthropic] ANTHROPIC_MODEL="${ANTHROPIC_MODEL}" は利用できません（404: ${detail.slice(0, 200)}）。` +
          `既定の "${DEFAULT_ANTHROPIC_MODEL}" で代替します。Vercel の環境変数 ANTHROPIC_MODEL を` +
          `現在提供中のモデルIDに更新するか、削除してください。`
      )
    }
    res = await post(apiKey, DEFAULT_ANTHROPIC_MODEL, body)
  }

  if (!res.ok) {
    throw new Error(`Anthropic API error: ${res.status} ${await res.text()}`)
  }
  return (await res.json()) as AnthropicMessageResponse
}

/** レスポンスのテキストブロックを連結して返す */
export function anthropicText(data: AnthropicMessageResponse): string {
  return (Array.isArray(data?.content) ? data.content : [])
    .filter((b) => b?.type === 'text')
    .map((b) => b.text || '')
    .join('')
    .trim()
}
