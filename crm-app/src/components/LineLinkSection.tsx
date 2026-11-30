'use client'

import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { MessageCircle, Link2, Unlink, RefreshCw } from 'lucide-react'
import type { Customer, LineContactLite } from '@/types'
import { cn } from '@/lib/utils'

function fmtDateTime(d: Date | string | null | undefined) {
  if (!d) return ''
  try { return format(typeof d === 'string' ? parseISO(d) : d, 'M/d HH:mm') } catch { return '' }
}

type UnlinkedContact = LineContactLite & { customerId: string | null }

/**
 * 顧客詳細の「公式LINE」ブロック。
 * - 紐づけ済み: LINE の表示名と紐づけ日を表示。解除ボタン
 * - 未紐づけ: 「友だちから選ぶ」で、顧客と紐づいていない LINE 友だち（氏名・電話番号を送ってきたが
 *   自動照合できなかった人など）の一覧を出し、CA が選んで紐づける
 */
export function LineLinkSection({ customer, onUpdate }: { customer: Customer; onUpdate: () => Promise<void> }) {
  const contact = customer.lineContact ?? null
  const [picking, setPicking] = useState(false)
  const [candidates, setCandidates] = useState<UnlinkedContact[] | null>(null)
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function loadCandidates() {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/line/contacts?unlinked=1', { cache: 'no-store' })
      if (!res.ok) throw new Error('一覧の取得に失敗しました')
      const rows = await res.json() as UnlinkedContact[]
      setCandidates(rows)
      setSelected(rows.length === 1 ? rows[0].lineUserId : '')
    } catch (e) {
      setError(String((e as Error).message || e))
    } finally { setLoading(false) }
  }

  async function openPicker() {
    setPicking(true)
    await loadCandidates()
  }

  async function link() {
    if (!selected) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/line/contacts/${encodeURIComponent(selected)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: customer.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '紐づけに失敗しました')
      setPicking(false)
      setCandidates(null)
      await onUpdate()
    } catch (e) {
      setError(String((e as Error).message || e))
    } finally { setLoading(false) }
  }

  async function unlink() {
    if (!contact) return
    if (!confirm(`LINE「${contact.displayName || '表示名なし'}」との紐づけを解除しますか？`)) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/line/contacts/${encodeURIComponent(contact.lineUserId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: null }),
      })
      if (!res.ok) throw new Error('解除に失敗しました')
      await onUpdate()
    } catch (e) {
      setError(String((e as Error).message || e))
    } finally { setLoading(false) }
  }

  const btn = 'flex items-center gap-1 text-xs px-2 py-1 rounded border transition-colors disabled:opacity-50'

  if (contact) {
    const blocked = contact.status === 'ブロック'
    return (
      <div className="text-xs text-gray-700 space-y-1.5">
        <div className="flex items-start gap-2">
          <span className="text-gray-400 mt-0.5 shrink-0"><MessageCircle size={14} /></span>
          <span className="text-gray-500 shrink-0 w-20 pt-0.5">LINE</span>
          <span className="flex-1">
            <span className={cn('inline-block px-1.5 py-0.5 rounded font-medium mr-1.5',
              blocked ? 'bg-gray-200 text-gray-600' : 'bg-green-100 text-green-800')}>
              {blocked ? 'ブロック中' : '紐づけ済'}
            </span>
            {contact.displayName || '（表示名なし）'}
          </span>
        </div>
        <div className="pl-[6.5rem] text-gray-400 space-y-0.5">
          {contact.linkedAt && <div>紐づけ日: {fmtDateTime(contact.linkedAt)}</div>}
          {contact.lastMessageAt && <div>最終受信: {fmtDateTime(contact.lastMessageAt)}</div>}
        </div>
        <div className="pl-[6.5rem]">
          <button onClick={unlink} disabled={loading}
            className={cn(btn, 'border-gray-200 text-gray-500 hover:text-red-600 hover:border-red-300')}>
            <Unlink size={12} />紐づけを解除
          </button>
        </div>
        {error && <p className="pl-[6.5rem] text-red-600">{error}</p>}
      </div>
    )
  }

  return (
    <div className="text-xs text-gray-700 space-y-2">
      <div className="flex items-start gap-2">
        <span className="text-gray-400 mt-0.5 shrink-0"><MessageCircle size={14} /></span>
        <span className="text-gray-500 shrink-0 w-20 pt-0.5">LINE</span>
        <span className="flex-1 text-gray-400">未紐づけ</span>
      </div>
      {!picking ? (
        <div className="pl-[6.5rem]">
          <button onClick={openPicker} disabled={loading}
            className={cn(btn, 'border-gray-200 text-gray-600 hover:text-blue-600 hover:border-blue-300')}>
            <Link2 size={12} />友だちから選んで紐づける
          </button>
        </div>
      ) : (
        <div className="bg-gray-50 rounded-lg p-2 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-gray-600">顧客と紐づいていない LINE 友だち</span>
            <button onClick={loadCandidates} disabled={loading} className="text-gray-400 hover:text-blue-500" title="再読み込み">
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
          {candidates === null ? (
            <p className="text-gray-400">読み込み中...</p>
          ) : candidates.length === 0 ? (
            <p className="text-gray-400 leading-relaxed">
              候補がありません。候補者に公式LINEを友だち追加してもらい、氏名と電話番号を送ってもらってください。
            </p>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1">
              {candidates.map((c) => (
                <label key={c.lineUserId}
                  className={cn('flex items-start gap-2 p-1.5 rounded cursor-pointer border',
                    selected === c.lineUserId ? 'bg-blue-50 border-blue-300' : 'bg-white border-gray-200 hover:border-gray-300')}>
                  <input type="radio" name="line-contact" className="mt-0.5" checked={selected === c.lineUserId}
                    onChange={() => setSelected(c.lineUserId)} />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="font-medium text-gray-800 truncate">{c.displayName || '（表示名なし）'}</span>
                      <span className={cn('px-1 py-0.5 rounded text-[10px]',
                        c.status === '要確認' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-500')}>{c.status}</span>
                      <span className="text-gray-400 ml-auto shrink-0">{fmtDateTime(c.lastMessageAt || c.followedAt)}</span>
                    </span>
                    {c.lastMessage && <span className="block text-gray-600 truncate">受信: {c.lastMessage}</span>}
                    {c.note && <span className="block text-gray-400 truncate">{c.note}</span>}
                  </span>
                </label>
              ))}
            </div>
          )}
          {error && <p className="text-red-600">{error}</p>}
          <div className="flex items-center gap-2">
            <button onClick={link} disabled={loading || !selected}
              className={cn(btn, 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700')}>
              <Link2 size={12} />この友だちを紐づける
            </button>
            <button onClick={() => { setPicking(false); setError('') }} disabled={loading}
              className={cn(btn, 'border-gray-200 text-gray-500 hover:text-gray-700')}>
              キャンセル
            </button>
          </div>
          <p className="text-gray-400">紐づけると候補者の LINE に「ご登録を確認しました」と1通送信されます。</p>
        </div>
      )}
    </div>
  )
}
