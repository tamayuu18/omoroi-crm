import crypto from 'crypto'

// 候補者向け求人票の公開リンク。
// URL は /share/jobs/<求人ID>/<署名> で、署名は求人IDを秘密鍵でHMACしたもの。
// DBに列を足さずに「推測できないURL」を作れる。求人を「停止」「クローズ」にするとページは募集終了表示になる。
// 秘密鍵は SHARE_SECRET（無ければ next-auth の NEXTAUTH_SECRET）。どちらも無い環境では発行できない。

function secret(): string | undefined {
  return process.env.SHARE_SECRET || process.env.NEXTAUTH_SECRET || undefined
}

export function isShareConfigured(): boolean {
  return !!secret()
}

export function shareToken(jobId: string): string | undefined {
  const s = secret()
  if (!s) return undefined
  return crypto.createHmac('sha256', s).update(`job-share:${jobId}`).digest('base64url').slice(0, 24)
}

export function verifyShareToken(jobId: string, token: string): boolean {
  const expected = shareToken(jobId)
  if (!expected || !token || token.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token))
}

export function sharePath(jobId: string): string | undefined {
  const t = shareToken(jobId)
  return t ? `/share/jobs/${encodeURIComponent(jobId)}/${t}` : undefined
}

// 求人詳細（detail）を「【見出し】\n本文」の並びとして分解する。
// 見出しの前にある本文は label 無しの先頭ブロックになる。
export type DetailSection = { label?: string; body: string }
export function parseJobDetail(detail: string | null | undefined): DetailSection[] {
  if (!detail?.trim()) return []
  const sections: DetailSection[] = []
  let current: DetailSection | undefined
  for (const raw of detail.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/[​‌‍﻿]/g, '')
    const m = line.match(/^\s*【(.+?)】\s*$/)
    if (m) {
      if (current && current.body.trim()) sections.push({ ...current, body: current.body.trim() })
      current = { label: m[1].trim(), body: '' }
      continue
    }
    if (!current) current = { body: '' }
    current.body += (current.body ? '\n' : '') + line
  }
  if (current && current.body.trim()) sections.push({ ...current, body: current.body.trim() })
  return sections
}
