'use client'

import { useState, useEffect, useCallback } from 'react'
import { X, Loader2, Merge, AlertTriangle, Check } from 'lucide-react'
import { format, parseISO } from 'date-fns'
import type { DuplicateGroup, MergeDuplicatesResult } from '@/lib/jobDedupe'
import { jobSourceLabel } from '@/lib/constants'
import { cn } from '@/lib/utils'

// APIのJSONでは日時が文字列になる
type GroupView = Omit<DuplicateGroup, 'jobs'> & {
  jobs: (Omit<DuplicateGroup['jobs'][number], 'createdAt' | 'updatedAt'> & { createdAt: string; updatedAt: string })[]
}

const fmt = (d: string) => {
  try { return format(parseISO(d), 'yyyy/MM/dd') } catch { return '' }
}

// 求人マスタの「重複を整理」：同じ求人票URLで二重に登録された求人を見つけ、確実なものだけ1件にまとめる。
// 要確認（URLは同じだが企業名が違う／企業名・職種は同じだがURLが違う）は一覧に出すだけで変更しない。
export function JobDedupeModal({ onClose, onMerged }: { onClose: () => void; onMerged: () => void }) {
  const [groups, setGroups] = useState<GroupView[] | null>(null)
  const [error, setError] = useState('')
  // 統合するグループ（確実な重複は初期状態で全て選択）
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [merging, setMerging] = useState(false)
  const [result, setResult] = useState<MergeDuplicatesResult | null>(null)

  const load = useCallback(() =>
    fetch('/api/jobs/duplicates', { cache: 'no-store' })
      .then(async res => {
        if (!res.ok) throw new Error()
        const d = await res.json()
        const gs: GroupView[] = d.groups ?? []
        setGroups(gs)
        setSelected(new Set(gs.filter(g => g.sure).map(g => g.key)))
      })
      .catch(() => {
        setGroups([])
        setError('重複の確認に失敗しました')
      }), [])
  useEffect(() => { load() }, [load])

  const sure = (groups ?? []).filter(g => g.sure)
  const unsure = (groups ?? []).filter(g => !g.sure)
  const targets = sure.filter(g => selected.has(g.key))
  const deleteCount = targets.reduce((n, g) => n + g.jobs.length - 1, 0)

  const toggle = (key: string) =>
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  async function handleMerge() {
    if (!targets.length) return
    const ok = confirm(
      `重複 ${targets.length}組を統合し、${deleteCount}件の求人を削除します。\n` +
      `提案履歴は残す求人に付け替えられ、候補者に送った求人票リンクも残す求人へ案内されます。\n\n実行しますか？`
    )
    if (!ok) return
    setMerging(true)
    setError('')
    try {
      const res = await fetch('/api/jobs/duplicates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: targets.map(g => ({ keeperId: g.keeperId, ids: g.jobs.map(j => j.id).filter(id => id !== g.keeperId) })),
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || `統合に失敗しました (${res.status})`)
      setResult(d)
      onMerged()
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '統合に失敗しました')
    } finally {
      setMerging(false)
    }
  }

  const renderJob = (g: GroupView, j: GroupView['jobs'][number]) => {
    const keep = g.sure && j.id === g.keeperId
    return (
      <li key={j.id} className={cn('p-2.5 flex items-start gap-3', keep && g.sure && 'bg-green-50/60')}>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-gray-900">{j.title}</span>
            <span className="text-xs text-gray-500">{j.company}</span>
            <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">{j.status}</span>
            {j.source && j.source !== 'manual' && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600">{jobSourceLabel(j.source)}</span>
            )}
          </div>
          <div className="text-[11px] text-gray-400 mt-0.5 flex gap-2 flex-wrap">
            <span>登録 {fmt(j.createdAt)}</span>
            <span>提案 {j.proposalCount}件</span>
            {j.area && <span>📍 {j.area.split('\n')[0]}</span>}
            {j.salary && <span>💴 {j.salary}</span>}
            {j.sourceUrl && (
              <a href={j.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline truncate max-w-[18rem]">
                {j.sourceUrl}
              </a>
            )}
          </div>
        </div>
        {g.sure && (
          <span className={cn('shrink-0 text-[11px] px-2 py-0.5 rounded-full',
            keep ? 'bg-green-100 text-green-700' : 'bg-red-50 text-red-600')}>
            {keep ? '残す' : '統合して削除'}
          </span>
        )}
      </li>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl my-8">
        <div className="flex items-center justify-between border-b px-6 py-4">
          <h2 className="text-lg font-bold flex items-center gap-2"><Merge size={18} className="text-[#0070D2]" /> 求人の重複を整理</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
        </div>

        <div className="p-6 space-y-5 text-sm text-gray-700">
          {result && (
            <div className="bg-green-50 border border-green-100 rounded-lg p-3 space-y-1">
              <p className="font-medium text-green-800 flex items-center gap-1.5">
                <Check size={15} /> 統合しました：{result.merged.length}組（削除 {result.merged.reduce((n, m) => n + m.deletedIds.length, 0)}件
                ／ 提案履歴の付け替え {result.merged.reduce((n, m) => n + m.movedProposals, 0)}件）
              </p>
              {result.skipped.length > 0 && (
                <ul className="text-xs text-amber-700 list-disc pl-5">
                  {result.skipped.map((s, i) => <li key={i}>{s.ids.length}件のグループを統合しませんでした：{s.reason}</li>)}
                </ul>
              )}
            </div>
          )}
          {error && <p className="text-xs text-red-600">{error}</p>}

          {groups === null ? (
            <p className="flex items-center gap-2 text-gray-500"><Loader2 size={15} className="animate-spin" /> 重複を確認しています…</p>
          ) : groups.length === 0 ? (
            <p className="text-gray-500">重複している求人はありません。</p>
          ) : (
            <>
              <section className="space-y-2">
                <h3 className="font-medium text-gray-900">
                  確実な重複（元求人票URLと企業名が同じ）：{sure.length}組
                </h3>
                {sure.length === 0 ? (
                  <p className="text-xs text-gray-500">自動で統合できる重複はありません。</p>
                ) : (
                  <>
                    <p className="text-xs text-gray-500">
                      提案履歴の多い求人（同数なら登録が古い方）を残し、他の求人の提案履歴を残す方へ付け替えてから削除します。
                      残す方で空欄の項目は削除する方の値で埋め、メモは両方残します。統合しないものはチェックを外してください。
                    </p>
                    <div className="space-y-2">
                      {sure.map(g => (
                        <div key={g.key} className={cn('border rounded-lg overflow-hidden', selected.has(g.key) ? 'border-blue-200' : 'border-gray-200 opacity-70')}>
                          <label className="flex items-center gap-2 px-3 py-2 bg-gray-50 text-xs text-gray-600 cursor-pointer">
                            <input type="checkbox" checked={selected.has(g.key)} onChange={() => toggle(g.key)} disabled={merging} />
                            <span>{g.jobs.length}件 ・ {g.reason}</span>
                          </label>
                          <ul className="divide-y divide-gray-100">{g.jobs.map(j => renderJob(g, j))}</ul>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </section>

              {unsure.length > 0 && (
                <section className="space-y-2">
                  <h3 className="font-medium text-gray-900 flex items-center gap-1.5">
                    <AlertTriangle size={15} className="text-amber-500" /> 要確認（変更しません）：{unsure.length}組
                  </h3>
                  <p className="text-xs text-gray-500">
                    取り違えの可能性があるため自動では統合しません。重複と分かったものは、不要な方を手で削除するか「クローズ」にしてください。
                  </p>
                  <div className="space-y-2">
                    {unsure.map(g => (
                      <div key={g.key} className="border border-amber-100 rounded-lg overflow-hidden">
                        <div className="px-3 py-2 bg-amber-50/60 text-xs text-amber-800">{g.jobs.length}件 ・ {g.reason}</div>
                        <ul className="divide-y divide-gray-100">{g.jobs.map(j => renderJob(g, j))}</ul>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t px-6 py-4">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">閉じる</button>
          <button onClick={handleMerge} disabled={merging || !targets.length}
            className="flex items-center gap-1.5 px-4 py-2 text-sm bg-[#0070D2] text-white rounded-lg hover:bg-[#005fb2] disabled:opacity-50">
            {merging ? <Loader2 size={15} className="animate-spin" /> : <Merge size={15} />}
            {targets.length ? `${targets.length}組を統合（${deleteCount}件を削除）` : '統合する重複がありません'}
          </button>
        </div>
      </div>
    </div>
  )
}
