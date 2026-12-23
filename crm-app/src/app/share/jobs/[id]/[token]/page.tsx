import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { format } from 'date-fns'
import { getJobById } from '@/lib/db'
import { verifyShareToken, parseJobDetail, sharePath } from '@/lib/jobShare'
import { resolveJobRedirect } from '@/lib/jobDedupe'

export const dynamic = 'force-dynamic'

// 候補者に共有する求人票ページ（ログイン不要）。
// 手数料率・社内メモ・取得元など社内向けの情報は表示しない。検索エンジンにも載せない。
// LINE等にURLを貼ったときのプレビュー（タイトル・説明文）には「おもろい求人票」だけを出す。
// ここで description を指定しないと、ルートの「キャリアアドバイザー業務支援CRM」が引き継がれて表示される。
const SHARE_TITLE = 'おもろい求人票'
export const metadata: Metadata = {
  title: SHARE_TITLE,
  description: SHARE_TITLE,
  openGraph: { title: SHARE_TITLE, description: SHARE_TITLE, siteName: SHARE_TITLE, type: 'website' },
  twitter: { card: 'summary', title: SHARE_TITLE, description: SHARE_TITLE },
  robots: { index: false, follow: false },
}

type Params = Promise<{ id: string; token: string }>

export default async function SharedJobPage({ params }: { params: Params }) {
  const { id, token } = await params
  if (!verifyShareToken(id, token)) notFound()
  const job = await getJobById(id)
  if (!job) {
    // 重複の統合で削除された求人なら、残した求人の求人票へ案内する（候補者に送ったリンクを生かす）
    const mergedInto = await resolveJobRedirect(id)
    const path = mergedInto ? sharePath(mergedInto) : undefined
    if (path) redirect(path)
    notFound()
  }

  const open = job.status === '募集中'
  // 見出しと重複する項目（企業名・職種）、社内向けの項目（出典・案件番号）は候補者向けページでは省く
  const same = (a: string, b: string | null) => a.replace(/\s+/g, '') === (b ?? '').replace(/\s+/g, '')
  const sections = parseJobDetail(job.detail)
    .map(s => ({ ...s, body: s.body.split('\n').filter(l => !/^案件番号\s*[:：]/.test(l)).join('\n').trim() }))
    .filter(s => s.body)
    .filter(s => s.label !== '出典')
    .filter(s => !(s.label === '企業名' && same(s.body, job.company)))
    .filter(s => !(s.label === '職種' && same(s.body, job.title)))
  const areaLines = (job.area ?? '').split('\n').map(s => s.trim()).filter(Boolean)
  const facts = [
    { label: '雇用形態', value: job.employment },
    { label: '勤務地', value: areaLines[0] },
    { label: '給与', value: job.salary },
  ].filter(f => f.value)

  return (
    <div className="min-h-full bg-gray-50">
      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-12">
        <p className="text-xs font-medium tracking-widest text-gray-500 mb-2">求人票</p>
        <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 leading-snug">{job.title}</h1>
        <p className="text-base text-gray-700 mt-1">{job.company}</p>

        {!open ? (
          <div className="mt-8 bg-white border border-gray-200 rounded-xl p-6 text-center">
            <p className="font-medium text-gray-900">この求人は現在募集を終了しています。</p>
            <p className="text-sm text-gray-500 mt-2">他の求人については担当のキャリアアドバイザーまでお問い合わせください。</p>
          </div>
        ) : (
          <>
            {facts.length > 0 && (
              <dl className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
                {facts.map(f => (
                  <div key={f.label} className="bg-white border border-gray-200 rounded-xl px-4 py-3">
                    <dt className="text-xs text-gray-500">{f.label}</dt>
                    <dd className="text-sm font-medium text-gray-900 mt-0.5 whitespace-pre-wrap">{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}

            {areaLines.length > 1 && (
              <div className="mt-3 bg-white border border-gray-200 rounded-xl px-4 py-3">
                <p className="text-xs text-gray-500">勤務地の詳細</p>
                <p className="text-sm text-gray-800 mt-0.5 whitespace-pre-wrap">{areaLines.slice(1).join('\n')}</p>
              </div>
            )}

            {sections.length > 0 && (
              <div className="mt-8 bg-white border border-gray-200 rounded-xl divide-y divide-gray-100">
                {sections.map((s, i) => (
                  <section key={i} className="px-5 py-5">
                    {s.label && <h2 className="text-sm font-bold text-gray-900 mb-2">{s.label}</h2>}
                    <p className="text-sm text-gray-800 leading-relaxed whitespace-pre-wrap break-words">{s.body}</p>
                  </section>
                ))}
              </div>
            )}

            <div className="mt-8 bg-blue-50 border border-blue-100 rounded-xl px-5 py-4 text-sm text-gray-700">
              <p className="font-medium text-gray-900">ご応募・ご質問について</p>
              <p className="mt-1">
                この求人票は紹介会社よりご案内しています。ご応募や条件のご相談は、担当のキャリアアドバイザーまでご連絡ください。
              </p>
            </div>
          </>
        )}

        <p className="mt-6 text-xs text-gray-400 text-right">最終更新 {format(job.updatedAt, 'yyyy/MM/dd')}</p>
      </div>
    </div>
  )
}
