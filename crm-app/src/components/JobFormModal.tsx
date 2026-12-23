'use client'

import { useState, useRef } from 'react'
import { X, Link2, Loader2, FileText, Upload, AlertTriangle } from 'lucide-react'
import type { Job, JobSummary } from '@/types'
import type { JobDraft } from '@/lib/jobScrape'
import { JOB_STATUS_OPTIONS, JOB_SOURCE_OPTIONS, jobSourceLabel } from '@/lib/constants'
import { cn } from '@/lib/utils'

const inp =
  'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500'

type FormState = {
  company: string
  title: string
  area: string
  salary: string
  employment: string
  feeRate: string
  status: string
  detail: string
  note: string
  source: string
  sourceUrl: string
}

const emptyForm: FormState = {
  company: '', title: '', area: '', salary: '', employment: '',
  feeRate: '', status: '募集中', detail: '', note: '', source: 'manual', sourceUrl: '',
}

// 取込時の重複チェックで見つかった登録済み求人（一覧用の項目＋提案件数）
export type ExistingJob = JobSummary & { proposalCount?: number }

// 求人の新規登録・編集フォーム（求人マスタ／顧客の提案タブで共用）。
// 保存に成功すると onSaved(job) に作成/更新後の求人を渡す。
// 同じ求人票URLの求人が既にあるときは、取込・保存の前に一覧を出して「その求人を使う」か「別の求人として続ける」かを選べる。
// onSelectExisting(job) は「その求人を使う」を押したときに呼ばれる（求人マスタでは編集を開く／提案タブではその求人を提案する）。
export function JobFormModal({
  job, title, onClose, onSaved, onSelectExisting, selectExistingLabel,
}: {
  job?: Job | null
  title?: string
  onClose: () => void
  onSaved: (job: Job) => void
  onSelectExisting?: (job: ExistingJob) => void
  selectExistingLabel?: string
}) {
  const [form, setForm] = useState<FormState>(
    job
      ? {
          company: job.company, title: job.title, area: job.area ?? '', salary: job.salary ?? '',
          employment: job.employment ?? '', feeRate: job.feeRate ?? '', status: job.status,
          detail: job.detail ?? '', note: job.note ?? '', source: job.source ?? 'manual', sourceUrl: job.sourceUrl ?? '',
        }
      : emptyForm
  )
  const [url, setUrl] = useState(job?.sourceUrl ?? '')
  const [scraping, setScraping] = useState(false)
  const [msg, setMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [showPaste, setShowPaste] = useState(false)
  const [htmlPaste, setHtmlPaste] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  // 重複チェックで見つかった登録済み求人。null なら未確認／該当なし
  const [dupes, setDupes] = useState<ExistingJob[] | null>(null)
  // 「別の求人として続ける」を選んだら、以降この画面では重複チェックで止めない
  const [allowDup, setAllowDup] = useState(false)
  // 重複チェックで止めた処理（取込／保存）。「別の求人として続ける」で再開する
  const pendingRef = useRef<(() => void) | null>(null)

  const set = (k: keyof FormState, v: string) => setForm(p => ({ ...p, [k]: v }))

  // 取得した下書きをフォームに流し込む（空の項目は既存の入力を残す）
  function applyDraft(d: JobDraft, fallbackUrl: string) {
    setForm(p => ({
      ...p,
      company: d.company ?? p.company,
      title: d.title ?? p.title,
      area: d.area ?? p.area,
      salary: d.salary ?? p.salary,
      employment: d.employment ?? p.employment,
      feeRate: d.feeRate ?? p.feeRate,
      detail: d.detail ?? p.detail,
      // 媒体を判定できた場合だけ取得元を上書きする（「自社」を選んだ上で対象外URLを取り込んでも消さない）
      source: d.source && d.source !== 'manual' ? d.source : p.source,
      sourceUrl: d.sourceUrl || fallbackUrl || p.sourceUrl,
    }))
  }

  // 求人票PDF（jobuddy）をサーバーで解析してフォームに流し込む
  async function importPdf(file: File) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setMsg('PDFファイルを選択してください')
      return
    }
    setPdfBusy(true)
    setMsg('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/jobs/import-pdf', { method: 'POST', body: fd })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || `PDFの読み取りに失敗しました (${res.status})`)
      applyDraft(d, '')
      if (d.sourceUrl) setUrl(d.sourceUrl)
      if (d.company || d.title) {
        setMsg(`求人票PDF（${file.name}）から取得しました。内容を確認・修正して保存してください。`)
      } else {
        setMsg(d._debug?.error ?? 'PDFから求人情報を読み取れませんでした。手入力してください。')
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'PDFの読み取りに失敗しました')
    } finally {
      setPdfBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // 同じ求人票URLで登録済みの求人を探す（編集中の求人自身は除く）。確認できなかったときは該当なし扱い
  async function findExisting(target: string): Promise<ExistingJob[]> {
    try {
      const params = new URLSearchParams({ url: target })
      if (job?.id) params.set('exclude', job.id)
      const res = await fetch(`/api/jobs/duplicates?${params}`, { cache: 'no-store' })
      if (!res.ok) return []
      const d = await res.json()
      return Array.isArray(d.jobs) ? d.jobs : []
    } catch {
      return []
    }
  }

  // 重複チェックで止めた処理を「別の求人として」やり直す
  function continueAsNew() {
    setAllowDup(true)
    setDupes(null)
    const pending = pendingRef.current
    pendingRef.current = null
    pending?.()
  }

  // URL取得（html未指定）またはHTML貼り付け（html指定）で下書きを取得する。
  // force=true は重複チェックを通した後の再実行
  async function runScrape(html?: string, force = false) {
    if (!url) { setMsg('先に求人票URLを入力してください'); return }
    setScraping(true)
    setMsg('')
    try {
      if (!force && !allowDup) {
        const found = await findExisting(url)
        if (found.length) {
          setDupes(found)
          pendingRef.current = () => runScrape(html, true)
          return
        }
      }
      const res = await fetch('/api/jobs/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(html ? { url, html } : { url }),
      })
      if (!res.ok) throw new Error()
      const d: JobDraft = await res.json()
      applyDraft(d, url)
      const label = d.source === 'manual' ? '対象外サイト' : jobSourceLabel(d.source)
      if (d.company || d.title) {
        setMsg(`${label}から取得しました。内容を確認・修正して保存してください。`)
        setShowPaste(false)
      } else {
        // 失敗理由を診断情報から表示し、HTML貼り付けを促す
        const dbg: NonNullable<JobDraft['_debug']> = d._debug ?? { fetched: false, extracted: false }
        const parts = [
          dbg.error ? `理由: ${dbg.error}` : dbg.status ? `HTTP ${dbg.status}` : null,
          typeof dbg.length === 'number' ? `取得サイズ: ${dbg.length}文字` : null,
          dbg.snippet ? `受信内容: ${dbg.snippet}` : null,
        ].filter(Boolean)
        const reason = parts.length ? `（${parts.join(' / ')}）` : ''
        setMsg(`${label}：サーバーからの自動取得ができませんでした${reason}。下の「ページのHTMLを貼り付けて取込」をお試しください。`)
        setShowPaste(true)
      }
    } catch {
      setMsg('取得に失敗しました。ページのHTMLを貼り付けて取込するか、手入力してください。')
      setShowPaste(true)
    } finally {
      setScraping(false)
    }
  }

  // force=true は重複チェックを通した後の再実行（同じURLの求人があっても別の求人として保存する）
  async function handleSave(force = false) {
    if (!form.company || !form.title) {
      setMsg('企業名と職種は必須です')
      return
    }
    setSaving(true)
    setMsg('')
    try {
      const payload = {
        ...form,
        area: form.area || null, salary: form.salary || null, employment: form.employment || null,
        feeRate: form.feeRate || null, detail: form.detail || null, note: form.note || null,
        sourceUrl: form.sourceUrl || null,
        allowDuplicate: force || allowDup,
      }
      const res = await fetch(job ? `/api/jobs/${job.id}` : '/api/jobs', {
        method: job ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        // 同じ求人票URLの求人が既にある：一覧を出して「その求人を使う／別の求人として保存」を選んでもらう
        if (res.status === 409 && Array.isArray(err.duplicates) && err.duplicates.length) {
          setDupes(err.duplicates)
          pendingRef.current = () => handleSave(true)
          return
        }
        throw new Error(err.error || `保存に失敗しました (${res.status})`)
      }
      const saved: Job = await res.json()
      onSaved(saved)
      onClose()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '保存に失敗しました')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl my-8">
        <div className="flex items-center justify-between border-b px-6 py-4">
          <h2 className="text-lg font-bold">{title ?? (job ? '求人を編集' : '求人を追加')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
        </div>

        <div className="p-6 space-y-4">
          {/* URL取込 */}
          <div className="bg-blue-50/60 border border-blue-100 rounded-lg p-3 space-y-2">
            <label className="block text-xs font-medium text-gray-600 flex items-center gap-1">
              <Link2 size={13} /> 求人票URLから自動取得（サーカス / ジョビンズ / jobuddy）
            </label>
            <div className="flex gap-2">
              <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." className={inp} />
              <button onClick={() => runScrape()} disabled={scraping || !url}
                className="shrink-0 flex items-center gap-1.5 bg-[#0070D2] text-white px-3 py-2 rounded-lg text-sm hover:bg-[#005fb2] disabled:opacity-50">
                {scraping ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />}取込
              </button>
            </div>

            {/* HTML貼り付けフォールバック（JoBins等はJSで描画されるため“描画後”のHTMLが必要） */}
            <button type="button" onClick={() => setShowPaste(v => !v)}
              className="text-xs text-blue-600 hover:underline">
              {showPaste ? '▼' : '▶'} 取り込めない場合：ページのHTMLを貼り付けて取込（ジョビンズはこちら）
            </button>
            {showPaste && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-gray-600 leading-relaxed bg-amber-50 border border-amber-100 rounded-md p-2 space-y-1">
                  <p className="font-medium text-amber-800">
                    ジョビンズは表示後にJavaScriptで中身が作られるため「ページのソースを表示」では取れません。次のどちらかで“描画後のHTML”をコピーしてください。
                  </p>
                  <p><b>かんたんな方法（推奨）：</b> 求人ページ上で右クリック→「検証」→上部の「Console」タブ→ 下の1行を貼って Enter → 自動でコピーされるので、この欄に貼り付け(⌘V)。</p>
                  <code className="block bg-white border rounded px-2 py-1 select-all font-mono text-[11px]">copy(document.documentElement.outerHTML)</code>
                  <p><b>別の方法：</b> 右クリック→「検証」→「Elements(要素)」タブで一番上の <code>&lt;html&gt;</code> を右クリック→ Copy →「Copy outerHTML」。</p>
                </div>
                <textarea value={htmlPaste} onChange={e => setHtmlPaste(e.target.value)} rows={4}
                  placeholder="<html> ... </html>" className={inp + ' font-mono text-[11px] resize-y'} />
                <button onClick={() => runScrape(htmlPaste)} disabled={scraping || !url || !htmlPaste}
                  className="flex items-center gap-1.5 bg-[#0070D2] text-white px-3 py-1.5 rounded-lg text-sm hover:bg-[#005fb2] disabled:opacity-50">
                  {scraping ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}貼り付けたHTMLから取込
                </button>
              </div>
            )}
          </div>

          {/* PDF取込（jobuddy の求人票） */}
          <div
            className={cn('border border-dashed rounded-lg p-3 space-y-2 transition-colors',
              dragOver ? 'border-blue-400 bg-blue-50' : 'border-gray-300 bg-gray-50/60')}
            onDragOver={e => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => {
              e.preventDefault()
              setDragOver(false)
              const f = e.dataTransfer.files?.[0]
              if (f) importPdf(f)
            }}
          >
            <label className="block text-xs font-medium text-gray-600 flex items-center gap-1">
              <FileText size={13} /> 求人票PDFから自動取得（jobuddy の「求人票」を印刷したPDF）
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) importPdf(f) }} />
              <button type="button" onClick={() => fileRef.current?.click()} disabled={pdfBusy}
                className="flex items-center gap-1.5 bg-white border border-gray-300 text-gray-700 px-3 py-2 rounded-lg text-sm hover:bg-gray-100 disabled:opacity-50">
                {pdfBusy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                {pdfBusy ? '読み取り中...' : 'PDFを選択'}
              </button>
              <span className="text-[11px] text-gray-500">ここにPDFをドラッグ＆ドロップしても取り込めます</span>
            </div>
          </div>

          {/* 同じ求人票URLの求人が既にあるときの選択 */}
          {dupes && dupes.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2">
              <p className="text-sm font-medium text-amber-800 flex items-center gap-1.5">
                <AlertTriangle size={15} /> この求人票URLの求人は既に登録されています（{dupes.length}件）
              </p>
              <p className="text-xs text-amber-700">
                同じ求人を二重に登録しないよう、登録済みの求人を使うか、別の求人として続けるかを選んでください。
              </p>
              <ul className="bg-white border border-amber-100 rounded-md divide-y divide-amber-100">
                {dupes.map(d => (
                  <li key={d.id} className="p-2.5 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-gray-900 truncate">{d.title}</div>
                      <div className="text-xs text-gray-600 truncate">{d.company}</div>
                      <div className="text-[11px] text-gray-400 mt-0.5 flex gap-2 flex-wrap">
                        <span>{d.status}</span>
                        {d.source && d.source !== 'manual' && <span>{jobSourceLabel(d.source)}</span>}
                        {d.area && <span>📍 {d.area.split('\n')[0]}</span>}
                        {d.salary && <span>💴 {d.salary}</span>}
                        {typeof d.proposalCount === 'number' && <span>提案 {d.proposalCount}件</span>}
                        {d.sourceUrl && (
                          <a href={d.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">求人票</a>
                        )}
                      </div>
                    </div>
                    {onSelectExisting && (
                      <button type="button" onClick={() => { onSelectExisting(d); onClose() }}
                        className="shrink-0 text-xs px-2.5 py-1.5 bg-[#0070D2] text-white rounded-lg hover:bg-[#005fb2]">
                        {selectExistingLabel ?? 'この求人を使う'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-4">
                <button type="button" onClick={continueAsNew} className="text-xs text-gray-700 hover:underline">
                  別の求人として続ける（重複を承知で登録）
                </button>
                <button type="button" onClick={() => { setDupes(null); pendingRef.current = null }} className="text-xs text-gray-400 hover:underline">
                  閉じる
                </button>
              </div>
            </div>
          )}

          {msg && <p className="text-xs text-red-600">{msg}</p>}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">企業名 *</label>
              <input value={form.company} onChange={e => set('company', e.target.value)} className={inp} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">募集状況</label>
              <select value={form.status} onChange={e => set('status', e.target.value)} className={inp}>
                {JOB_STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">職種・ポジション *</label>
              <input value={form.title} onChange={e => set('title', e.target.value)} className={inp} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">取得元</label>
              <select value={form.source} onChange={e => set('source', e.target.value)} className={inp}>
                {JOB_SOURCE_OPTIONS.map(s => <option key={s} value={s}>{jobSourceLabel(s)}</option>)}
              </select>
              <p className="text-[11px] text-gray-500 mt-1">媒体を介さず企業と直接やり取りしている求人は「自社」を選択</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">勤務地</label>
              <input value={form.area} onChange={e => set('area', e.target.value)} className={inp} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">想定年収</label>
              <input value={form.salary} onChange={e => set('salary', e.target.value)} className={inp} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">雇用形態</label>
              <input value={form.employment} onChange={e => set('employment', e.target.value)} className={inp} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">手数料率</label>
              <input value={form.feeRate} onChange={e => set('feeRate', e.target.value)} placeholder="例: 35%" className={inp} />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">求人詳細・条件</label>
            <textarea value={form.detail} onChange={e => set('detail', e.target.value)} rows={6} className={inp + ' resize-y'} />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">メモ</label>
            <textarea value={form.note} onChange={e => set('note', e.target.value)} rows={2} className={inp + ' resize-y'} />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t px-6 py-4">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">キャンセル</button>
          <button onClick={() => handleSave()} disabled={saving}
            className="px-4 py-2 text-sm bg-[#0070D2] text-white rounded-lg hover:bg-[#005fb2] disabled:opacity-50">
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
