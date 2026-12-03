// ブラウザ側：候補者向け求人票の公開リンク取得とクリップボードコピー（求人マスタ／提案タブで共用）

// 求人IDごとの公開URL（絶対URL）。取得できなかったIDは含まれない。
export async function fetchJobShareLinks(ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0) return {}
  const res = await fetch('/api/jobs/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error ?? '公開リンクの取得に失敗しました')
  }
  const { links } = (await res.json()) as { links: Record<string, string> }
  const out: Record<string, string> = {}
  for (const [id, path] of Object.entries(links)) out[id] = `${location.origin}${path}`
  return out
}

export async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // クリップボードAPIが使えない環境向けフォールバック
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
  }
}
