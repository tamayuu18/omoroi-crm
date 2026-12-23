'use client'

import { useState, useEffect, useCallback } from 'react'
import { Briefcase, Plus, Trash2, Pencil, Share2, Check, RefreshCw, X, Merge } from 'lucide-react'
import type { Job, JobSummary } from '@/types'
import { JOB_STATUS_OPTIONS, JOB_SOURCE_OPTIONS, jobSourceLabel } from '@/lib/constants'
import { JobFormModal } from '@/components/JobFormModal'
import { JobDedupeModal } from '@/components/JobDedupeModal'
import { fetchJobShareLinks, copyToClipboard } from '@/lib/shareClient'
import { cn } from '@/lib/utils'

const inp =
  'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500'

const statusColor: Record<string, string> = {
  募集中: 'bg-green-100 text-green-700',
  停止: 'bg-yellow-100 text-yellow-700',
  クローズ: 'bg-gray-100 text-gray-500',
}


export function JobsClient() {
  const [jobs, setJobs] = useState<JobSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [modalJob, setModalJob] = useState<Job | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [sharedId, setSharedId] = useState<string | null>(null)
  const [showDedupe, setShowDedupe] = useState(false)
  // 全件再取込の進捗・結果
  const [reimport, setReimport] = useState<{
    done: number
    total: number
    current?: string
    results?: { updated: number; skipped: number; failed: { label: string; error: string }[] }
  } | null>(null)

  const fetchJobs = useCallback(async () => {
    const params = new URLSearchParams()
    if (search) params.set('search', search)
    if (statusFilter) params.set('status', statusFilter)
    if (sourceFilter) params.set('source', sourceFilter)
    const res = await fetch(`/api/jobs?${params}`, { cache: 'no-store' })
    if (res.ok) setJobs(await res.json())
    setLoading(false)
  }, [search, statusFilter, sourceFilter])

  useEffect(() => { fetchJobs() }, [fetchJobs])

  async function handleDelete(job: JobSummary) {
    if (!confirm(`「${job.company} / ${job.title}」を削除しますか？`)) return
    const res = await fetch(`/api/jobs/${job.id}`, { method: 'DELETE' })
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      alert(body?.error ?? '求人の削除に失敗しました')
      return
    }
    fetchJobs()
  }

  // 候補者向け求人票（ログイン不要の公開ページ）のリンクをコピーする
  async function handleShare(job: JobSummary) {
    try {
      const links = await fetchJobShareLinks([job.id])
      const url = links[job.id]
      if (!url) throw new Error('公開リンクを発行できませんでした')
      await copyToClipboard(url)
      setSharedId(job.id)
      setTimeout(() => setSharedId(null), 1800)
    } catch (e) {
      alert(e instanceof Error ? e.message : '公開リンクの取得に失敗しました')
    }
  }

  // 元求人票URLのある求人を1件ずつ再取込し、求人詳細・条件を最新の取込ロジックで更新する
  // （過去に取り込んだ求人にも、記載内容を全て載せる改善を適用するため）
  async function handleReimportAll() {
    const res = await fetch('/api/jobs', { cache: 'no-store' })
    if (!res.ok) { alert('求人一覧の取得に失敗しました'); return }
    const all: JobSummary[] = await res.json()
    const targets = all.filter(j => j.sourceUrl && j.source !== 'own')
    const skipped = all.length - targets.length
    if (!targets.length) { alert('元求人票URLのある求人がありません'); return }
    const ok = confirm(
      `元求人票URLのある求人 ${targets.length}件を取り直し、求人詳細・条件を最新の内容に更新します。\n` +
      `企業名・職種・メモは変更しません。空欄の勤務地・年収・雇用形態・手数料率は埋めます。\n` +
      `求人詳細・条件は取り直した内容で丸ごと置き換わります（手入力で足した行は残りません）。\n\n実行しますか？`
    )
    if (!ok) return
    setReimport({ done: 0, total: targets.length })
    const failed: { label: string; error: string }[] = []
    let updated = 0
    for (const [i, j] of targets.entries()) {
      const label = `${j.company} / ${j.title}`
      setReimport({ done: i, total: targets.length, current: label })
      try {
        const r = await fetch(`/api/jobs/${j.id}/reimport`, { method: 'POST' })
        const body = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`)
        updated++
      } catch (e) {
        failed.push({ label, error: e instanceof Error ? e.message : '失敗しました' })
      }
    }
    setReimport({ done: targets.length, total: targets.length, results: { updated, skipped, failed } })
    fetchJobs()
  }

  function openNew() { setModalJob(null); setShowModal(true) }
  // 一覧は求人票本文（detail）を含まないので、編集時だけ1件分を取り直す
  async function openEdit(j: JobSummary) {
    const res = await fetch(`/api/jobs/${j.id}`, { cache: 'no-store' })
    if (!res.ok) { alert('求人の取得に失敗しました'); return }
    setModalJob(await res.json())
    setShowModal(true)
  }

  return (
    <div className="max-w-screen-xl mx-auto px-4 py-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
          <Briefcase size={20} className="text-[#0070D2]" /> 求人マスタ
        </h1>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowDedupe(true)}
            title="同じ求人票URLで二重に登録された求人を見つけて1件にまとめます"
            className="flex items-center gap-1.5 bg-white border border-gray-300 text-gray-700 px-3 py-2 rounded-lg text-sm hover:bg-gray-100">
            <Merge size={15} /> 重複を整理
          </button>
          <button onClick={handleReimportAll} disabled={!!reimport && !reimport.results}
            title="元求人票URLのある求人を取り直し、求人詳細・条件を最新の取込内容に更新します"
            className="flex items-center gap-1.5 bg-white border border-gray-300 text-gray-700 px-3 py-2 rounded-lg text-sm hover:bg-gray-100 disabled:opacity-50">
            <RefreshCw size={15} className={reimport && !reimport.results ? 'animate-spin' : ''} /> URLから全件を再取込
          </button>
          <button onClick={openNew}
            className="flex items-center gap-1.5 bg-[#0070D2] text-white px-3 py-2 rounded-lg text-sm hover:bg-[#005fb2]">
            <Plus size={16} /> 求人を追加
          </button>
        </div>
      </div>

      {reimport && (
        <div className="bg-blue-50/60 border border-blue-100 rounded-lg p-3 text-sm text-gray-700 space-y-1">
          {!reimport.results ? (
            <p>再取込中… {reimport.done}/{reimport.total} 件{reimport.current ? `（${reimport.current}）` : ''}</p>
          ) : (
            <>
              <div className="flex items-start justify-between gap-2">
                <p>
                  再取込が完了しました：更新 {reimport.results.updated} 件
                  {reimport.results.failed.length > 0 && ` / 失敗 ${reimport.results.failed.length} 件`}
                  {reimport.results.skipped > 0 && ` / 対象外（URLなし・自社求人）${reimport.results.skipped} 件`}
                </p>
                <button onClick={() => setReimport(null)} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
              </div>
              {reimport.results.failed.length > 0 && (
                <ul className="text-xs text-red-600 list-disc pl-5">
                  {reimport.results.failed.map((f, i) => <li key={i}>{f.label}：{f.error}</li>)}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="企業名・職種・勤務地で検索"
          className={inp + ' max-w-xs'} />
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
          <option value="">全状況</option>
          {JOB_STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
          <option value="">全取得元</option>
          {JOB_SOURCE_OPTIONS.map(s => <option key={s} value={s}>{jobSourceLabel(s)}</option>)}
        </select>
      </div>

      {loading ? (
        <div className="animate-pulse space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="h-16 bg-white rounded-xl" />)}</div>
      ) : jobs.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm p-10 text-center text-gray-400 text-sm">求人がありません。「求人を追加」から登録してください。</div>
      ) : (
        <div className="bg-white rounded-xl shadow-sm divide-y divide-gray-50">
          {jobs.map(j => (
            <div key={j.id} className="p-4 flex items-start gap-3 hover:bg-gray-50">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-gray-900">{j.title}</span>
                  <span className={cn('text-xs px-2 py-0.5 rounded-full', statusColor[j.status] ?? 'bg-gray-100 text-gray-500')}>{j.status}</span>
                  {j.source && j.source !== 'manual' && (
                    <span className={cn('text-xs px-2 py-0.5 rounded-full',
                      j.source === 'own' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-600')}>
                      {jobSourceLabel(j.source)}
                    </span>
                  )}
                </div>
                <div className="text-sm text-gray-600 mt-0.5">{j.company}</div>
                <div className="text-xs text-gray-400 mt-1 flex gap-3 flex-wrap">
                  {j.area && <span>📍 {j.area.split('\n')[0]}</span>}
                  {j.salary && <span>💴 {j.salary}</span>}
                  {j.feeRate && <span>手数料 {j.feeRate}</span>}
                  {j.sourceUrl && <a href={j.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">求人票</a>}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button onClick={() => handleShare(j)}
                  title="候補者向け求人票のリンクをコピー（ログイン不要で閲覧できます）"
                  className={cn('flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs border',
                    sharedId === j.id ? 'border-green-500 text-green-600 bg-green-50' : 'border-gray-200 text-gray-500 hover:text-blue-600 hover:border-blue-300')}>
                  {sharedId === j.id ? <><Check size={13} />コピー済</> : <><Share2 size={13} />候補者にシェア</>}
                </button>
                <button onClick={() => openEdit(j)} className="p-2 text-gray-400 hover:text-blue-600"><Pencil size={15} /></button>
                <button onClick={() => handleDelete(j)} className="p-2 text-gray-400 hover:text-red-600"><Trash2 size={15} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && (
        <JobFormModal job={modalJob} onClose={() => setShowModal(false)} onSaved={() => fetchJobs()}
          onSelectExisting={j => openEdit(j)} selectExistingLabel="この求人を開く" />
      )}
      {showDedupe && <JobDedupeModal onClose={() => setShowDedupe(false)} onMerged={() => fetchJobs()} />}
    </div>
  )
}
