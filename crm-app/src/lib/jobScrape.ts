import { parse } from 'node-html-parser'
import { normalizeGlyphs } from './text'

// 求人票URLから抽出した下書き（Jobフォームへ流し込む）
export type JobDraft = {
  company?: string
  title?: string
  area?: string
  salary?: string
  employment?: string
  feeRate?: string
  detail?: string
  source: 'circus' | 'jobins' | 'jobuddy' | 'manual'
  sourceUrl: string
  // 自動取得の診断情報（UIで失敗理由を表示するため）
  // snippet: サーバーが実際に受け取ったHTMLの先頭抜粋（bot対策の遮断ページか本物かの判別用）
  _debug?: { fetched: boolean; status?: number; length?: number; extracted: boolean; error?: string; snippet?: string }
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

// ===== 取りこぼし防止（求人票の記載内容を削らず全て詳細欄に載せる）=====
// 各媒体のスクレイパは主要項目を見出し付きで整形するが、それ以外の記載が落ちないよう、
// 取得データに残っている文字列を「その他の記載事項」として詳細欄の末尾に追加する。

export const OTHER_SECTION_LABEL = 'その他の記載事項'

const normForCompare = (s: string) => s.replace(/[\s　]+/g, '').toLowerCase()

// 下書きのどこか（詳細・企業名・職種・勤務地・年収・雇用形態）に既に含まれている文字列か（空白を無視して比較）
export function draftHaystack(draft: JobDraft): string {
  return normForCompare([draft.detail, draft.company, draft.title, draft.area, draft.salary, draft.employment, draft.feeRate]
    .filter(Boolean).join('\n'))
}

export function appendOtherSection(draft: JobDraft, items: { label?: string; value: string }[]): void {
  const hay = draftHaystack(draft)
  const seen = new Set<string>()
  const kept: string[] = []
  for (const { label, value } of items) {
    const v = value.trim()
    const key = normForCompare(v)
    if (!key || seen.has(key) || hay.includes(key)) continue
    seen.add(key)
    kept.push(label ? (v.includes('\n') ? `${label}:\n${v}` : `${label}: ${v}`) : v)
  }
  if (!kept.length) return
  const section = `【${OTHER_SECTION_LABEL}】\n${kept.join('\n')}`
  draft.detail = draft.detail ? `${draft.detail}\n\n${section}` : section
}

// 求人の記載内容ではないキー（ID・画像・日時・並び順など）。これ以外の文字列は全て残す
const NOISE_KEY =
  /(^|_)(id|ids|uuid|key|token|hash|slug|image|images|img|icon|logo|thumbnail|photo|avatar|path|created_at|updated_at|deleted_at|published_at|sort|order|rank|version|lat|lng|latitude|longitude|color|class|style|href|src)(_|$)|(^|[a-z])(Id|Ids|Uuid|Key|Token|Hash|Slug|Image|Images|Img|Icon|Logo|Thumbnail|Photo|Avatar|Path|At|Sort|Order|Rank|Version|Lat|Lng|Latitude|Longitude|Color|Class|Style|Href|Src)$/
// 数値でも記載内容として意味を持つキー（従業員数・資本金・年収・休日数など）
const NUMERIC_CONTENT_KEY = /salary|income|employee|capital|age|holiday|day|hour|year|month|count|number|amount|fee|rate|min|max|bonus|sales|revenue|people|staff/i
const IMAGE_URL = /\.(png|jpe?g|gif|svg|webp|ico)(\?|$)/i

// 日本語の文字（ひらがな・全角カタカナ・漢字）。半角カタカナは読み仮名フィールドなので含めない
const JA_CHAR = /[\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff]/

// 人が読む記載内容かどうか。媒体のJSONには Y/N/X・mid_career・JP・2026/12/01・ID・読み仮名のような
// 内部コードが大量に入っていて、載せても意味が無いので除く。
// - 見出し付き: 1文字のフラグと snake_case の小文字コードだけ除く（「業種: IT」「求人番号: 00238762-c9f2b」などは残す）
// - 見出し無し: 日本語を含むもの、URL・メールアドレス、英文（4語以上）だけ残す
function isReadableContent(text: string, labeled: boolean): boolean {
  if (text.length < 2) return false
  if (labeled) return !/^[a-z]+(_[a-z0-9]+)*$/.test(text)
  if (JA_CHAR.test(text)) return true
  if (/^https?:\/\//i.test(text) || /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(text)) return true
  return text.split(/\s+/).length >= 4
}

// JSONを再帰的に辿り、記載内容と思われる葉（文字列・数値）を「見出し → 値」で集める。
// labels に無いキーは、内部キー名（job.peopleAndCorporateCulture など）を見せても意味が無いので
// 見出し無しで本文だけ載せる。exclude（既に載せた本文）に含まれる値は除く。
export function collectLeafTexts(
  obj: unknown,
  labels: Record<string, string> = {},
  skipKeys: string[] = [],
  exclude = '',
): { label?: string; value: string }[] {
  const out: { label?: string; value: string }[] = []
  const byLabel = new Map<string, string[]>()
  const seen = new Set<object>()
  const skip = new Set(skipKeys.map(k => k.toLowerCase()))
  const hay = normForCompare(exclude)
  const walk = (v: unknown, path: string[]) => {
    if (v == null) return
    if (typeof v === 'object') {
      if (seen.has(v)) return
      seen.add(v)
      if (Array.isArray(v)) { for (const x of v) walk(x, path); return }
      for (const [k, x] of Object.entries(v)) {
        if (k.startsWith('@') || k.startsWith('_')) continue
        if (skip.has(k.toLowerCase()) || NOISE_KEY.test(k)) continue
        walk(x, [...path, k])
      }
      return
    }
    const key = path[path.length - 1] ?? ''
    let text: string | undefined
    if (typeof v === 'string') {
      const s = v.trim()
      if (!s || IMAGE_URL.test(s)) return
      // 数字だけ・真偽値風の文字列はID/フラグとみなす（ただし数値が意味を持つキーは残す）
      if (/^(\d+|true|false|null)$/i.test(s) && !NUMERIC_CONTENT_KEY.test(key)) return
      text = s.includes('<') ? stripTags(s) : s
    } else if (typeof v === 'number') {
      if (!NUMERIC_CONTENT_KEY.test(key) || !Number.isFinite(v)) return
      text = String(v)
    } else return
    if (!text) return
    const pathKey = path.join('.')
    const label = labels[pathKey] ?? labels[key]
    if (!isReadableContent(text, !!label)) return
    // 見出しが無い数値だけの値（年齢・年収の数字など）は何の数かわからないので載せない
    if (!label && /^[\d.,]+$/.test(text)) return
    // 既に企業名・職種・本文などに載っている値は重複させない
    const cmp = normForCompare(text)
    if (!cmp || hay.includes(cmp)) return
    // 見出しが無いものはキー経路ごとにまとめるが、出力時には見出しを付けない
    const group = label ?? `\u0000${pathKey}`
    const arr = byLabel.get(group) ?? []
    if (!arr.includes(text)) arr.push(text)
    byLabel.set(group, arr)
  }
  walk(obj, [])
  for (const [group, values] of byLabel) {
    const short = values.every(x => x.length <= 40 && !x.includes('\n'))
    const label = group.startsWith('\u0000') ? undefined : group
    out.push({ label, value: values.join(short ? '・' : '\n') })
  }
  return out
}

export function detectSource(url: string): JobDraft['source'] {
  try {
    const host = new URL(url).hostname
    if (host.includes('circus-job.com')) return 'circus'
    if (host.includes('jobins.jp')) return 'jobins'
    if (host.includes('jobuddy.jp')) return 'jobuddy'
  } catch {
    /* 不正URL */
  }
  return 'manual'
}

async function fetchHtml(url: string): Promise<{ html: string; status: number }> {
  const origin = (() => { try { return new URL(url).origin } catch { return undefined } })()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        'Upgrade-Insecure-Requests': '1',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-User': '?1',
        'sec-ch-ua': '"Chromium";v="120", "Not A(Brand";v="99"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        ...(origin ? { Referer: origin } : {}),
      },
      redirect: 'follow',
      signal: ctrl.signal,
    })
    const html = await res.text()
    return { html, status: res.status }
  } finally {
    clearTimeout(timer)
  }
}

// ===== サーカス（Next.js __NEXT_DATA__ のJSONを解析）=====
type MasterNode = { id: number; name: string; items?: MasterNode[] }

function flattenMaster(node: { items?: MasterNode[] } | undefined): Map<number, string> {
  const map = new Map<number, string>()
  const walk = (items?: MasterNode[]) => {
    for (const it of items ?? []) {
      if (typeof it.id === 'number' && typeof it.name === 'string') map.set(it.id, it.name)
      if (it.items) walk(it.items)
    }
  }
  walk(node?.items)
  return map
}

function scrapeCircus(html: string, url: string): JobDraft {
  const draft: JobDraft = { source: 'circus', sourceUrl: url }
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) return draft
  let data: any
  try {
    data = JSON.parse(m[1])
  } catch {
    return draft
  }
  const pageProps = data?.props?.pageProps
  const job = pageProps?.publicJob?.job
  const master = pageProps?.initialState?.master
  if (!job) return draft

  draft.company = job.company?.name ?? undefined
  draft.title = job.name ?? undefined

  // 想定年収
  const sal = job.expectedAnnualSalary
  if (sal && (sal.min || sal.max)) draft.salary = `${sal.min ?? ''}万円〜${sal.max ?? ''}万円`

  // 雇用形態（IDをmasterでラベル化）
  const empMap = flattenMaster(master?.employmentTypes)
  if (Array.isArray(job.employmentTypes)) {
    const labels = job.employmentTypes.map((id: number) => empMap.get(id)).filter(Boolean)
    if (labels.length) draft.employment = labels.join('・')
  }

  // 勤務地（都道府県IDをmasterでラベル化＋詳細）
  const prefMap = flattenMaster(master?.prefectures)
  const prefs = (job.addresses ?? [])
    .map((a: any) => prefMap.get(a.prefecture))
    .filter(Boolean)
  const areaParts = [prefs.join('・'), job.addressDetail].filter(Boolean)
  if (areaParts.length) draft.area = areaParts.join('\n')

  // 詳細（仕事内容・必須要件・内定可能性が高い人など）
  const detailParts = [
    job.jobDescriptions && `【仕事内容】\n${job.jobDescriptions}`,
    job.minimumQualification && `【応募必須要件】\n${job.minimumQualification}`,
    job.idealCandidate && `【内定の可能性が高い人】\n${job.idealCandidate}`,
    job.annualSalaryExample && `【給与・年収例】\n${job.annualSalaryExample}`,
  ].filter(Boolean)
  if (detailParts.length) draft.detail = detailParts.join('\n\n')

  // 手数料率（法令表記テキストから「○○％」を抽出）
  const feeText: string = job.jobPostOwnerCompany?.employmentLaw?.commissionFee ?? ''
  const fee = feeText.match(/(\d+(?:\.\d+)?)\s*[%％]/)
  if (fee) draft.feeRate = `${fee[1]}%`

  // 上で拾わなかった記載（勤務時間・休日・福利厚生・選考・企業情報など）も残さず載せる。
  // 福利厚生・休日・特徴などは master のID番号で入っていることがあるので、先に名称へ戻す。
  // 対象は求人（job）だけ。紹介会社側の情報（agent / jobPostOwnerCompany）と、職業紹介事業者の
  // 法定記載（employmentLaw: 個人情報の取扱い・違約金・手数料の定型文）は求人票の内容ではないので除く
  appendOtherSection(draft, collectLeafTexts(resolveMasterIds(job, master), CIRCUS_LABELS, CIRCUS_SKIP_KEYS, draftHaystack(draft)))

  return draft
}

// master（{ welfares: { items: [{id, name}] }, ... }）を使い、求人JSON内のID番号（数値・数値配列）を名称に置き換える。
// キーは master のキーと同名、または単数/複数形・末尾 Id(s) の違いまで許容する（welfare → welfares, welfareIds → welfares）
function resolveMasterIds(obj: unknown, master: unknown): unknown {
  const m = asObj(master)
  if (!m) return obj
  const maps = new Map<string, Map<number, string>>()
  for (const [k, v] of Object.entries(m)) {
    const flat = flattenMaster((Array.isArray(v) ? { items: v } : asObj(v)) as { items?: MasterNode[] } | undefined)
    if (flat.size) maps.set(k.toLowerCase(), flat)
  }
  const findMap = (key: string): Map<number, string> | undefined => {
    const base = key.replace(/Ids?$/, '').replace(/_ids?$/, '').toLowerCase()
    const cands = [base, `${base}s`, base.replace(/s$/, ''), base.replace(/ies$/, 'y'), `${base.replace(/y$/, '')}ies`, `${base}es`]
    for (const c of cands) { const found = maps.get(c); if (found) return found }
    return undefined
  }
  const seen = new Set<object>()
  const walk = (v: unknown): unknown => {
    if (v == null || typeof v !== 'object') return v
    if (seen.has(v)) return undefined
    seen.add(v)
    if (Array.isArray(v)) return v.map(walk)
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      const ids = typeof x === 'number' ? [x] : Array.isArray(x) && x.length && x.every(n => typeof n === 'number') ? (x as number[]) : undefined
      const map = ids ? findMap(k) : undefined
      if (ids && map) {
        const names = ids.map(id => map.get(id)).filter((n): n is string => !!n)
        // 名称に戻せたものは Id(s) を除いたキーで持つ（ID扱いで除外されないように）
        out[names.length ? k.replace(/Ids?$/, '').replace(/_ids?$/, '') : k] = names.length ? names.join('・') : x
      } else {
        out[k] = walk(x)
      }
    }
    return out
  }
  return walk(obj)
}

// 求人票の内容ではないサブツリー（紹介会社・求人票オーナー企業・職業紹介事業者の法定記載）
const CIRCUS_SKIP_KEYS = ['agent', 'jobPostOwnerCompany', 'employmentLaw', 'owner', 'ownerCompany']

// サーカスの求人JSONのキー → 見出し（判明しているもの。無いキーは経路をそのまま見出しにする）
const CIRCUS_LABELS: Record<string, string> = {
  name: '職種', 'company.name': '企業名', jobDescriptions: '仕事内容', minimumQualification: '応募必須要件',
  preferredQualification: '歓迎要件', idealCandidate: '内定の可能性が高い人', annualSalaryExample: '給与・年収例',
  addressDetail: '勤務地詳細', commissionFee: '紹介手数料', workingHours: '勤務時間', holidays: '休日・休暇',
  welfare: '福利厚生', benefits: '福利厚生', selectionProcess: '選考フロー', selectionFlow: '選考フロー',
  salaryDetail: '給与詳細', trialPeriod: '試用期間', smokingPolicy: '受動喫煙対策', recruitmentBackground: '募集背景',
  description: '説明', remarks: '備考', note: '備考', industry: '業種', numberOfEmployees: '従業員数', capital: '資本金',
  established: '設立', representative: '代表者', address: '所在地', businessDescription: '事業内容', homepage: 'ホームページ',
  welfares: '福利厚生', jobWelfares: '福利厚生', features: '特徴', feature: '特徴', jobFeatures: '特徴',
  holidayTypes: '休日', holidayType: '休日', holiday: '休日',
  industries: '業種', occupations: '職種分類', jobCategories: '職種分類', jobTypes: '職種分類', workStyles: '働き方',
  employmentTypes: '雇用形態', prefectures: '都道府県', 'addresses.prefecture': '勤務地（都道府県）',
  ages: '年齢', genders: '性別', educations: '学歴', languages: '語学', qualifications: '資格',
  peopleAndCorporateCulture: '社風・求める人物像', corporateCulture: '社風', companyCulture: '社風', 'company.industry': '業種',
  'company.description': '企業概要', 'company.businessDescription': '事業内容', 'company.address': '所在地',
  'company.numberOfEmployees': '従業員数', 'company.capital': '資本金', 'company.established': '設立', 'company.homepage': 'ホームページ',
  'company.url': 'ホームページ', appealPoint: 'アピールポイント', appealPoints: 'アピールポイント', businessContent: '事業内容',
  workLocation: '勤務地', workingPlace: '勤務地', annualHolidays: '年間休日', overtime: '時間外労働', bonus: '賞与', raise: '昇給',
  salaryIncrease: '昇給', allowance: '手当', allowances: '手当', insurance: '加入保険', socialInsurance: '社会保険',
  retirementBenefit: '退職金', transfer: '転勤', relocation: '転勤', probationPeriod: '試用期間', smoking: '受動喫煙対策',
  passiveSmoking: '受動喫煙対策', interviewCount: '面接回数', ageLimit: '年齢', education: '学歴', numberOfPositions: '募集人数',
  numberOfOpenings: '募集人数', recruitmentReason: '募集背景', reasonForRecruitment: '募集背景', jobPostRemarks: '備考',
  remarksForAgent: 'エージェント向け備考', pointsForRecommendation: '推薦のポイント', recommendPoint: '推薦のポイント',
  recommendationPoint: '推薦のポイント', ngCondition: 'NG条件', ngConditions: 'NG条件', careerPath: 'キャリアパス',
  organization: '組織構成', team: '配属組織', position: 'ポジション', missions: 'ミッション', mission: 'ミッション',
  attractiveness: '魅力', attraction: '魅力', workStyle: '働き方', remoteWork: 'リモートワーク', sideJob: '副業',
  dressCode: '服装', expectedAnnualSalaryDetail: '想定年収の補足', salaryRemarks: '給与備考', salaryNote: '給与備考',
  // 実データで確認したキー
  relocationProbability: '転勤の可能性', 'workHours.start': '勤務時間（開始）', 'workHours.end': '勤務時間（終了）',
  averageOvertime: '平均残業時間', locationComments: '勤務地の補足', salaryType: '給与形態', frequencyOfBonusPayments: '賞与回数',
  actualBonusPaymentsLastYear: '昨年度の賞与実績', salaryComments: '給与の補足', vacationSystems: '休暇制度',
  otherHolidaysAndVacations: 'その他の休日・休暇', otherBenefits: 'その他の福利厚生', benefitComments: '福利厚生の補足',
  requiredEducation: '必要な学歴', casualInterview: 'カジュアル面談', indoorSmokingPolicy: '受動喫煙対策',
  corporatePhilosophyAndVision: '企業理念・ビジョン', workAndProjects: '仕事・プロジェクト', payAndBenefits: '給与・待遇',
  'company.website': 'ホームページ', 'company.address.prefecture': '本社所在地（都道府県）', 'company.address.line1': '本社所在地',
  'company.address.line2': '本社所在地（建物）', 'company.businessStage': '企業規模', 'company.numberOfEmployee': '従業員数',
  'company.listedType': '上場区分', 'company.yearOfEstablishment': '設立年', 'company.businessPlan': '事業内容',
}

// ===== ジョビンズ =====
// ジョビンズは Laravel + Vue(Inertia.js) 構成。求人データはDOMではなく、
// HTML内の <div id="app" data-page="{...JSON...}"> に埋め込まれている。
// このJSONはサーバー取得の生HTML（JS未描画）にも含まれるため、まずこれを読む。
// 取れない場合のみ、描画済みDOM（貼り付けHTML等）向けのラベル走査にフォールバックする。

// HTML属性内のエンティティを復元（Inertiaは htmlspecialchars(ENT_QUOTES) 相当でエンコード）
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&#0?38;/g, '&')
    .replace(/&amp;/g, '&')
}

// HTML片からタグを除いてテキスト化（求人詳細のdescription整形用）
function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '・')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

// data-page 属性のJSONを取り出してパースする
function extractInertiaPage(html: string): unknown | undefined {
  const m = html.match(/data-page="([^"]*)"/)
  if (!m) return undefined
  try {
    return JSON.parse(decodeHtmlEntities(m[1]))
  } catch {
    return undefined
  }
}

// JSONを再帰走査し、候補キー（大小無視）に一致する最初の非空文字列/数値を返す
function deepFindString(obj: unknown, keys: string[], seen = new Set<object>()): string | undefined {
  if (obj == null || typeof obj !== 'object' || seen.has(obj)) return undefined
  seen.add(obj)
  const lowered = keys.map(k => k.toLowerCase())
  for (const [k, v] of Object.entries(obj)) {
    if (lowered.includes(k.toLowerCase())) {
      if (typeof v === 'string' && v.trim()) return v.trim()
      if (typeof v === 'number') return String(v)
    }
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      const found = deepFindString(v, keys, seen)
      if (found) return found
    }
  }
  return undefined
}

const f = (v: string | undefined, label: string) => (v ? `【${label}】\n${v}` : undefined)

// Inertiaの data-page JSON から求人下書きを組み立てる
function scrapeJobinsJson(page: unknown, url: string): JobDraft {
  const draft: JobDraft = { source: 'jobins', sourceUrl: url }
  // props配下に求人データがある想定。無ければpage全体を対象にする
  const props = (page && typeof page === 'object' && 'props' in page)
    ? (page as { props: unknown }).props : page

  draft.company = deepFindString(props, ['company_name', 'companyName', 'corporation_name', 'client_name', 'company', 'employer_name'])
  draft.title = deepFindString(props, ['job_title', 'jobTitle', 'position_name', 'position', 'occupation_name', 'title', 'job_name', 'name'])
  draft.salary = deepFindString(props, ['annual_income', 'annualIncome', 'expected_salary', 'salary_range', 'income_range', 'salary', 'income', 'annual_salary'])
  draft.area = deepFindString(props, ['work_location', 'workplace', 'work_place', 'location', 'prefecture_name', 'prefecture', 'area', 'work_address', 'address'])
  draft.employment = deepFindString(props, ['employment_type', 'employmentType', 'contract_type', 'employment', 'employment_status', 'work_style'])

  const detailParts = [
    f(deepFindString(props, ['job_description', 'jobDescription', 'business_content', 'job_content', 'work_content', 'description', 'detail']), '仕事内容'),
    f(deepFindString(props, ['application_requirement', 'requirement', 'required_condition', 'qualification', 'must_condition', 'required_skill']), '応募条件'),
    f(deepFindString(props, ['welcome_condition', 'preferred_condition', 'welcome_requirement', 'want_condition', 'welcome_skill']), '歓迎条件'),
    f(deepFindString(props, ['selection_flow', 'selection_process', 'interview_flow', 'process', 'flow']), '選考フロー'),
    f(deepFindString(props, ['salary_detail', 'salaryDetail', 'income_detail', 'treatment', 'benefit']), '給与・待遇'),
  ].filter(Boolean)
  if (detailParts.length) draft.detail = detailParts.join('\n\n')

  // 候補キーに一致しなかった記載も全て載せる
  appendOtherSection(draft, collectLeafTexts(props, JOBINS_LABELS, JOBINS_SKIP_KEYS, draftHaystack(draft)))

  return draft
}

// ジョビンズのJSONキー → 見出し（公開API・埋め込みJSON共通。無いキーは経路をそのまま見出しにする）
const JOBINS_LABELS: Record<string, string> = {
  company_name: '企業名', organization_name: '企業名', title: '職種', job_title: '職種', position_name: 'ポジション',
  reason_for_recruitment: '募集背景', job_description: '仕事内容', application_requirement_detail: '応募条件（必須）',
  application_requirement: '応募条件', welcome_condition: '歓迎条件', selection_flow: '選考フロー',
  salary_detials: '給与詳細', salary_details: '給与詳細', salary_detail: '給与詳細', working_hours: '勤務時間',
  holiday_details: '休日・休暇', holiday: '休日・休暇', welfare_benefits_detail: '福利厚生', benefits_and_welfare: '福利厚生',
  min_year_salary: '想定年収（下限・万円）', max_year_salary: '想定年収（上限・万円）', employment_status: '雇用形態',
  employment_type: '雇用形態', work_location_detail: '勤務地詳細', 'details.work_location.name': '勤務地（都道府県）',
  work_location: '勤務地', trial_period: '試用期間', overtime: '時間外労働', bonus: '賞与', salary_increase: '昇給',
  smoking: '受動喫煙対策', passive_smoking: '受動喫煙対策', number_of_openings: '募集人数', age: '年齢', gender: '性別',
  education: '学歴', industry: '業種', occupation: '職種分類', job_category: '職種分類', remarks: '備考', note: '備考',
  memo: '備考', transfer: '転勤', relocation: '転勤', probation: '試用期間', allowance: '手当', allowances: '手当',
  insurance: '加入保険', retirement: '退職金', annual_holidays: '年間休日', number_of_employees: '従業員数',
  employee_count: '従業員数', capital: '資本金', established: '設立', founded: '設立', representative: '代表者',
  ceo: '代表者', business_description: '事業内容', business_content: '事業内容', website: 'ホームページ',
  homepage: 'ホームページ', address: '所在地', headquarters: '本社所在地', fee: '紹介手数料', commission: '紹介手数料',
  refund: '返金規定', refund_policy: '返金規定', selection_process: '選考プロセス', interview_count: '面接回数',
  recruitment_background: '募集背景', appeal_point: 'アピールポイント', appeal_points: 'アピールポイント',
  recommended_person: '推薦したい人物像', ng_condition: 'NG条件', ng_conditions: 'NG条件',
  // 公開APIの実データで確認したキー
  vacancy_no: '求人番号', minimum_education_level: '必要な学歴', media_publication: '媒体掲載', send_scout: 'スカウト',
  'details.tags.characteristics.title': '特徴', estd_date: '設立', head_office_location: '本社所在地', sales_revenue: '売上高',
  amount_of_sales: '売上高', ipo: '上場区分', sub_industry: '業種（小分類）', job_type: '職種分類', sub_job_type: '職種分類（小分類）',
  update_date: '更新日', post_date: '掲載日', preferred_qualifications: '歓迎する資格・学歴', job_description_detail: '仕事内容（詳細）',
  number_of_hires: '募集人数', contract_period: '契約期間', probation_period_detail: '試用期間', overtime_hours: '平均残業時間',
  overtime_hours_details: '残業の補足', scope_of_change: '変更の範囲', min_month_salary: '月給（下限・万円）',
  max_month_salary: '月給（上限・万円）', stock_options: 'ストックオプション', bonus_details: '賞与', various_allowances: '諸手当',
  details_on_secondhand: '受動喫煙対策の補足', others: 'その他', 'details.overview.holiday.holiday': '休日',
}

// ジョビンズのJSONのうち、本社所在地と重複する分割住所、読み仮名、内部フラグなど載せないキー
const JOBINS_SKIP_KEYS = ['postal_code', 'prefecture', 'city', 'street_address', 'name_kana', 'pivot', 'can_recommend', 'success', 'message']

// 描画済みDOM向け：ラベル(h2/h3)走査で解析（貼り付けHTML等のフォールバック）
function scrapeJobinsDom(html: string, url: string): JobDraft {
  const draft: JobDraft = { source: 'jobins', sourceUrl: url }
  const root = parse(html)

  const navText = root.querySelector('nav span')?.text?.trim()
  if (navText) draft.company = navText

  const titleEl = root.querySelectorAll('p').find(p => p.classNames.includes('jb-font-medium'))
  if (titleEl) draft.title = titleEl.text.trim()

  const pairs: { label: string; value: string }[] = []
  for (const el of root.querySelectorAll('h2, h3')) {
    const label = el.text.trim()
    if (!label) continue
    const parent = el.parentNode
    if (!parent) continue
    const span = parent.querySelector('span')
    let value = span ? span.text.trim() : parent.text.replace(label, '').trim()
    value = value.replace(/\s+\n/g, '\n').trim()
    if (value && value !== label) pairs.push({ label, value })
  }
  const shortest = (label: string) => {
    const vs = pairs.filter(p => p.label === label).map(p => p.value)
    return vs.length ? vs.reduce((a, b) => (a.length <= b.length ? a : b)) : undefined
  }
  const longest = (label: string) => {
    const vs = pairs.filter(p => p.label === label).map(p => p.value)
    return vs.length ? vs.reduce((a, b) => (a.length >= b.length ? a : b)) : undefined
  }
  draft.salary = shortest('年収')
  draft.area = shortest('勤務地')
  draft.employment = shortest('雇用形態')
  const detailParts = [
    f(longest('仕事内容'), '仕事内容'),
    f(longest('応募条件'), '応募条件'),
    f(longest('歓迎条件'), '歓迎条件'),
    f(longest('選考フロー'), '選考フロー'),
    f(longest('給与詳細'), '給与詳細'),
  ].filter(Boolean)
  if (detailParts.length) draft.detail = detailParts.join('\n\n')

  // 上の見出し以外の項目（勤務時間・休日・福利厚生など）も全て載せる
  appendOtherSection(draft, pairs.map(p => ({ label: p.label, value: p.value })))

  return draft
}

// 「3,600,000円～6,000,000円」のような円表記を「360万円〜600万円」に直す（1万円未満の数は無視）
export function toManYen(s: string): string | undefined {
  const nums = [...s.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\s*円?/g)].map(m => Number(m[1].replace(/,/g, '')))
  const vals = nums.filter(n => n >= 10000)
  if (!vals.length) return undefined
  const fmt = (n: number) => {
    const man = n / 10000
    return (Number.isInteger(man) ? String(man) : man.toFixed(1)) + '万円'
  }
  return vals.length >= 2 ? `${fmt(vals[0])}〜${fmt(vals[1])}` : fmt(vals[0])
}

// ===== jobuddy（ジョバディ）=====
// 公開求人ページ https://jobuddy.jp/recruit/detail/<案件番号>/<枝番> はログイン不要で取得できる。
// 管理画面の求人票URL（/admin/.../kyujin_post/<案件番号>/<枝番>）や応募URL（/entry/...）は
// 同じ案件の公開ページURLに読み替える。
export function toJobuddyPublicUrl(url: string): string {
  const m = url.match(/jobuddy\.jp\/(?:admin\/[^/]+\/kyujin_post|entry|recruit\/detail)\/(\d+)\/(\w+)/)
  return m ? `https://jobuddy.jp/recruit/detail/${m[1]}/${m[2]}` : url
}

// 公開ページは <section> ごとに h2 見出し、その中に <div class="item"><h3>項目名</h3>…本文…</div> の並び
// （会社概要も同じ形）。見出しごとに本文を取り出し、見出し付きで詳細欄に並べる。
// 見出しの無い記載（キャッチコピー・特徴タグ・関連条件）も拾い、最後に本文領域の全文と突き合わせて
// 取りこぼしがあれば「その他の記載事項」として載せる。
type HtmlEl = ReturnType<typeof parse>

// 他求人の一覧・おすすめ・検索など、この求人の記載ではない領域
const JOBUDDY_SKIP_SECTION = /(^|\s)(company-other-kyujin|other-kyujin|recommendation-list|history-list|more-search|shortcut|tab-area|tab-panel|topic-path|breadcrumb)(\s|$)/

function isAncestor(a: HtmlEl, b: HtmlEl): boolean {
  for (let p = b.parentNode as HtmlEl | null; p; p = p.parentNode as HtmlEl | null) if (p === a) return true
  return false
}

function hasClass(el: HtmlEl | null | undefined, name: string): boolean {
  return !!el && !!el.classList && el.classList.contains(name)
}

function scrapeJobuddy(html: string, url: string): JobDraft {
  const publicUrl = toJobuddyPublicUrl(url)
  const draft: JobDraft = { source: 'jobuddy', sourceUrl: publicUrl }
  const root = parse(html)
  // タグ間の改行・インデントはレイアウト用なので除き、<br> と </p></li> だけを改行にする
  const text = (el: { innerHTML: string } | null | undefined) =>
    el ? normalizeGlyphs(stripTags(el.innerHTML.replace(/>\s+</g, '><').replace(/\s*<br\s*\/?>\s*/gi, '<br>')))
      .split('\n').map(l => l.trim()).filter(l => l !== '・').join('\n').replace(/\n{3,}/g, '\n\n') : ''
  const inSkipped = (el: HtmlEl) => {
    for (let p: HtmlEl | null = el; p; p = p.parentNode as HtmlEl | null) {
      if (p.classNames && JOBUDDY_SKIP_SECTION.test(` ${p.classNames} `)) return true
    }
    return false
  }

  const jp = findJobPosting(extractJsonLd(html))
  draft.company = root.querySelector('.company-name')?.text.trim() || deepFindString(jp?.hiringOrganization, ['name'])

  // 見出しごとの本文（文書順）。
  //  h3: .item の中なら見出し以外の部分、そうでなければ見出しに続く兄弟要素
  //  h2: セクション見出し。本文領域(.detail)のうち最初の h3/.item より前の要素（「選考手順」の説明文など）
  const blocks: { label: string; body: string }[] = []
  for (const h of root.querySelectorAll('h2, h3')) {
    if (inSkipped(h)) continue
    const label = h.text.replace(/\s+/g, ' ').trim()
    if (!label) continue
    let body = ''
    if (h.tagName === 'H3') {
      const item = h.closest('.item')
      if (item) {
        const clone = parse(item.outerHTML)
        clone.querySelector('.tag')?.remove()
        clone.querySelector('h3')?.remove()
        body = text(clone)
      } else {
        const tag = h.closest('.tag') ?? h
        const parts: string[] = []
        for (let el = tag.nextElementSibling; el; el = el.nextElementSibling) {
          if (hasClass(el, 'tag') || hasClass(el, 'item') || /^h[23]$/i.test(el.tagName)) break
          if (hasClass(el, 'border') || el.querySelector('iframe, video')) continue
          parts.push(text(el))
        }
        body = parts.filter(Boolean).join('\n')
      }
    } else {
      if (h.closest('.related-condition')) continue // 関連条件は下で別に拾う
      const section = h.closest('section')
      const detail = section?.childNodes.find(n => n.nodeType === 1 && hasClass(n as HtmlEl, 'detail')) as HtmlEl | undefined
      if (detail) {
        const parts: string[] = []
        for (const node of detail.childNodes) {
          if (node.nodeType !== 1) continue
          const el = node as HtmlEl
          if (hasClass(el, 'tag') || hasClass(el, 'item') || /^h[23]$/i.test(el.tagName)) break
          if (hasClass(el, 'border') || el.querySelector('iframe, video')) continue
          parts.push(text(el))
        }
        body = parts.filter(Boolean).join('\n')
      }
    }
    body = body.trim()
    if (body) blocks.push({ label, body })
  }
  const byLabel = (label: string) => blocks.find(b => b.label === label)?.body
  const firstLine = (s: string | undefined) => s?.split('\n')[0]?.trim() || undefined

  draft.title = root.querySelector('h1.kyujin-title')?.text.trim()
    || (typeof jp?.title === 'string' ? jp.title.trim() : undefined)
    || byLabel('職種')?.split('\n').pop()?.replace(/^・/, '').trim()
  draft.employment = firstLine(byLabel('雇用形態'))
  draft.area = firstLine(byLabel('勤務地'))
  const annual = byLabel('初年度想定年収')
  draft.salary = (annual && toManYen(annual)) || firstLine(byLabel('給与'))

  // 見出しの無い記載：キャッチコピー、特徴タグ（正社員・未経験歓迎など）、関連条件（職種分類・業種・特徴）
  const catchCopy = text(root.querySelector('.catch-copy'))
  const features = root.querySelectorAll('.kodawari li').map(li => li.text.trim()).filter(Boolean)
  const related: string[] = []
  for (const row of root.querySelectorAll('.related-condition > div')) {
    const label = row.querySelector('.tag')?.text.replace(/\s+/g, ' ').trim()
    const clone = parse(row.outerHTML)
    clone.querySelector('.tag')?.remove()
    const value = text(clone).split('\n').map(l => l.replace(/^・/, '').trim()).filter(Boolean).join(' ').replace(/\s*>\s*/g, ' > ')
    if (value) related.push(label ? `${label}: ${value}` : value)
  }

  const caseNo = deepFindString(jp?.identifier, ['value']) ?? publicUrl.match(/recruit\/detail\/(\d+)/)?.[1]
  const detailParts = [
    caseNo ? `案件番号: ${caseNo}` : undefined,
    catchCopy ? `【キャッチコピー】\n${catchCopy}` : undefined,
    features.length ? `【特徴】\n${features.join('・')}` : undefined,
    ...blocks.map(b => `【${b.label}】\n${b.body}`),
    related.length ? `【関連条件】\n${related.join('\n')}` : undefined,
  ].filter(Boolean)
  if (detailParts.length) draft.detail = detailParts.join('\n\n')

  // 取りこぼし防止：この求人の本文領域（他求人の一覧などを除く）の全文を行ごとに突き合わせ、
  // まだ載っていない行があれば全て「その他の記載事項」に載せる
  // （求人ヘッダーは企業名・職種・勤務地・特徴として上で拾っているので、応募ボタン等のUI文言を避けるため対象外）
  const headings = new Set(root.querySelectorAll('h1, h2, h3').map(h => h.text.replace(/\s+/g, ' ').trim()))
  const leftovers: { value: string }[] = []
  const main = root.querySelectorAll('section, .related-condition').filter(el => !inSkipped(el) && !hasClass(el, 'kyujin-header'))
  for (const sec of main) {
    if (main.some(o => o !== sec && isAncestor(o, sec))) continue // 入れ子の内側は外側で処理する
    const clone = parse(sec.outerHTML)
    for (const el of clone.querySelectorAll('script, style, noscript, img, picture, iframe, video, form, button, input, select, textarea')) el.remove()
    for (const el of clone.querySelectorAll('*')) {
      if (el.classNames && (JOBUDDY_SKIP_SECTION.test(` ${el.classNames} `) || hasClass(el, 'kyujin-header'))) el.remove()
    }
    for (const line of text(clone).split('\n')) {
      const t = line.replace(/^・/, '').trim()
      if (t && !headings.has(t)) leftovers.push({ value: t })
    }
  }
  appendOtherSection(draft, leftovers)
  return draft
}

// ===== JSON-LD(schema.org JobPosting) 解析 =====
// 求人ページはSEO用に <script type="application/ld+json"> の JobPosting を持つことが多い。
// これは生HTMLに含まれるため、サーバー取得でも読める。
function extractJsonLd(html: string): unknown[] {
  const blocks: unknown[] = []
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    try { blocks.push(JSON.parse(m[1].trim())) } catch { /* 壊れたJSONは無視 */ }
  }
  return blocks
}

function findJobPosting(blocks: unknown[]): Record<string, unknown> | undefined {
  const isJP = (o: unknown): o is Record<string, unknown> => {
    if (!o || typeof o !== 'object') return false
    const t = (o as Record<string, unknown>)['@type']
    return t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))
  }
  for (const b of blocks) {
    if (isJP(b)) return b
    if (b && typeof b === 'object') {
      const graph = (b as Record<string, unknown>)['@graph']
      if (Array.isArray(graph)) {
        const jp = graph.find(isJP)
        if (jp) return jp as Record<string, unknown>
      }
    }
  }
  return undefined
}

function scrapeJobinsJsonLd(jp: Record<string, unknown>, url: string): JobDraft {
  const draft: JobDraft = { source: 'jobins', sourceUrl: url }
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  draft.title = s(jp.title) ?? deepFindString(jp, ['title', 'name'])
  draft.company = deepFindString(jp.hiringOrganization, ['name', 'legalName'])
  draft.area = deepFindString(jp.jobLocation, ['addressRegion', 'addressLocality', 'streetAddress'])

  const emp = jp.employmentType
  draft.employment = typeof emp === 'string' ? emp
    : Array.isArray(emp) ? emp.filter(x => typeof x === 'string').join('・') || undefined
    : undefined

  const min = deepFindString(jp.baseSalary, ['minValue'])
  const max = deepFindString(jp.baseSalary, ['maxValue'])
  const val = deepFindString(jp.baseSalary, ['value'])
  draft.salary = (min || max) ? `${min ?? ''}〜${max ?? ''}` : val

  const desc = s(jp.description)
  if (desc) draft.detail = stripTags(desc)

  // description 以外の項目（応募資格・福利厚生・勤務時間・掲載日など）も全て載せる
  appendOtherSection(draft, collectLeafTexts(jp, SCHEMA_ORG_LABELS, ['description'], draftHaystack(draft)))

  return draft
}

// schema.org JobPosting のキー → 見出し
const SCHEMA_ORG_LABELS: Record<string, string> = {
  title: '職種', 'hiringOrganization.name': '企業名', 'hiringOrganization.legalName': '企業名（法人名）',
  'hiringOrganization.sameAs': '企業サイト', 'hiringOrganization.description': '企業情報',
  qualifications: '応募資格', responsibilities: '職務内容', skills: '求めるスキル', experienceRequirements: '必要な経験',
  educationRequirements: '学歴', jobBenefits: '福利厚生', workHours: '勤務時間', datePosted: '掲載日',
  validThrough: '掲載期限', industry: '業種', occupationalCategory: '職種分類', employmentType: '雇用形態',
  addressRegion: '都道府県', addressLocality: '市区町村', streetAddress: '住所', postalCode: '郵便番号',
  addressCountry: '国', minValue: '給与（下限）', maxValue: '給与（上限）', unitText: '給与単位', currency: '通貨',
  incentiveCompensation: 'インセンティブ', jobLocationType: '勤務形態', totalJobOpenings: '募集人数',
  specialCommitments: '特記事項', workPerformed: '業務内容', eligibilityToWorkRequirement: '就労要件',
  securityClearanceRequirement: '必要資格', jobStartDate: '入社時期', estimatedSalary: '想定給与',
}

// 診断用：HTML内にどのデータ形式が含まれるかを一覧化（原因特定を1往復で行うため）
function jobinsDiagnostic(html: string): string {
  const has = (re: RegExp) => (re.test(html) ? 'Y' : 'N')
  const count = (re: RegExp) => (html.match(re) || []).length
  return [
    `len=${html.length}`,
    `ld+json=${count(/application\/ld\+json/gi)}`,
    `JobPosting=${has(/JobPosting/)}`,
    `data-page=${has(/data-page=/)}`,
    `__NUXT__=${has(/__NUXT__/)}`,
    `__NEXT_DATA__=${has(/__NEXT_DATA__/)}`,
    `window.__=${has(/window\.__[A-Za-z]/)}`,
    `nav=${has(/<nav/i)}`,
    `h2=${count(/<h2/gi)}`,
    `jb-font-medium=${has(/jb-font-medium/)}`,
  ].join(' ')
}

function scrapeJobins(html: string, url: string): JobDraft {
  // 1) JSON-LD(JobPosting) 構造化データ
  const jp = findJobPosting(extractJsonLd(html))
  if (jp) {
    const draft = scrapeJobinsJsonLd(jp, url)
    if (draft.company || draft.title) return draft
  }
  // 2) 埋め込みJSON（Inertia data-page）
  const page = extractInertiaPage(html)
  if (page) {
    const draft = scrapeJobinsJson(page, url)
    if (draft.company || draft.title) return draft
  }
  // 3) DOM走査（描画済みHTML向け）
  const domDraft = scrapeJobinsDom(html, url)
  if (domDraft.company || domDraft.title) return domDraft

  // すべて失敗 → HTMLの構造診断を残す（次の手がかり）
  domDraft._debug = { fetched: true, extracted: false, snippet: `診断 ${jobinsDiagnostic(html)}` }
  return domDraft
}

// ===== ジョビンズ 公開API（URLだけで取込できる本命ルート）=====
// エンドポイント: https://api.jobins.jp/api/public/jobins-shared-job/view/<uuid>
// 認証不要のJSON。UUIDは公開求人ページURLの末尾から取得する。
function extractJobinsId(url: string): string | undefined {
  const m = url.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
  return m ? m[1] : undefined
}

const asObj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
const asStr = (v: unknown): string | undefined => {
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return undefined
}

// APIの data オブジェクトから求人下書きを組み立てる（レスポンス構造は実データで確認済み）
function scrapeJobinsApiData(data: unknown, url: string): JobDraft {
  const draft: JobDraft = { source: 'jobins', sourceUrl: url }
  const d = asObj(data)
  if (!d) return draft
  const details = asObj(d.details)
  const overview = asObj(details?.overview)

  draft.company = asStr(d.company_name) ?? asStr(details?.organization_name)
  draft.title = asStr(d.title)

  // 想定年収（万円単位）
  const ann = asObj(details?.annual_salary) ?? asObj(asObj(overview?.salary)?.annual_income)
  const min = asStr(ann?.min_year_salary)
  const max = asStr(ann?.max_year_salary)
  if (min || max) draft.salary = `${min ?? ''}万円〜${max ?? ''}万円`

  // 雇用形態
  draft.employment = asStr(details?.employment_status) ?? asStr(asObj(overview?.employment_type)?.employment_type)

  // 勤務地（都道府県 + 詳細住所）
  const prefs = Array.isArray(details?.work_location)
    ? (details!.work_location as unknown[]).map(x => asStr(asObj(x)?.name)).filter(Boolean)
    : []
  const locDetail = asStr(asObj(overview?.work_location)?.work_location_detail)
  const areaParts = [prefs.join('・') || undefined, locDetail].filter(Boolean)
  if (areaParts.length) draft.area = areaParts.join('\n')

  // 詳細（各項目を見出し付きで結合）
  const appReq = asObj(details?.application_requirements)
  const salary = asObj(overview?.salary)
  const emp = asObj(overview?.employment_type)
  const welfare = asObj(overview?.benefits_and_welfare)
  const holiday = asObj(overview?.holiday)
  const detailParts = [
    f(asStr(overview?.reason_for_recruitment), '募集背景'),
    f(asStr(overview?.job_description), '仕事内容'),
    f(asStr(appReq?.application_requirement_detail), '応募条件（必須）'),
    f(asStr(appReq?.welcome_condition), '歓迎条件'),
    f(asStr(details?.selection_flow) ?? asStr(overview?.selection_flow), '選考フロー'),
    f(asStr(salary?.salary_detials) ?? asStr(salary?.salary_details), '給与詳細'),
    f(asStr(emp?.working_hours), '勤務時間'),
    f(asStr(holiday?.holiday_details), '休日・休暇'),
    f(asStr(welfare?.welfare_benefits_detail), '福利厚生'),
  ].filter(Boolean)
  if (detailParts.length) draft.detail = detailParts.join('\n\n')

  // 上で拾わなかった項目（試用期間・年齢・学歴・手数料・企業情報など）も残さず載せる
  appendOtherSection(draft, collectLeafTexts(d, JOBINS_LABELS, JOBINS_SKIP_KEYS, draftHaystack(draft)))

  return draft
}

// 公開APIから求人JSONを取得（認証不要）。失敗時は undefined。
async function fetchJobinsApi(uuid: string): Promise<unknown | undefined> {
  const api = `https://api.jobins.jp/api/public/jobins-shared-job/view/${uuid}`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch(api, {
      headers: {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        Origin: 'https://jobins.jp',
        Referer: 'https://jobins.jp/',
      },
      redirect: 'follow',
      signal: ctrl.signal,
    })
    if (!res.ok) return undefined
    return await res.json().catch(() => undefined)
  } finally {
    clearTimeout(timer)
  }
}

// 与えられたHTMLから下書きを抽出する（サーバー取得できない場合に、ブラウザのHTMLを貼り付けて使う）。
export function scrapeFromHtml(source: JobDraft['source'], html: string, url: string): JobDraft {
  const draft = source === 'circus' ? scrapeCircus(html, url)
    : source === 'jobins' ? scrapeJobins(html, url)
    : source === 'jobuddy' ? scrapeJobuddy(html, url)
    : { source, sourceUrl: url }
  const extracted = !!(draft.company || draft.title)
  // 抽出できなかった場合は、スクレイパが残した診断（無ければHTML先頭抜粋）を添える
  // （bot対策の遮断ページ／ログイン画面なのか、本物のページなのかを判別するため）
  const snippet = extracted ? undefined : (draft._debug?.snippet ?? plainSnippet(html))
  draft._debug = { ...(draft._debug ?? { fetched: true, extracted }), fetched: true, extracted, length: html.length, snippet }
  return draft
}

// HTMLからタグを大まかに除いた先頭テキスト抜粋（診断表示用）
function plainSnippet(html: string, max = 220): string {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.slice(0, max)
}

// URLから求人票を取得して下書きを返す。失敗時は source を保持した空の下書き＋診断情報を返す。
export async function scrapeJob(url: string): Promise<JobDraft> {
  const source = detectSource(url)
  if (source === 'manual') {
    return { source: 'manual', sourceUrl: url, _debug: { fetched: false, extracted: false, error: '対象外サイト' } }
  }

  // ジョビンズは公開API（認証不要JSON）から直接取得する
  if (source === 'jobins') {
    const uuid = extractJobinsId(url)
    if (uuid) {
      try {
        const json = await fetchJobinsApi(uuid)
        const data = asObj(json)?.data
        if (data) {
          const draft = scrapeJobinsApiData(data, url)
          if (draft.company || draft.title) {
            draft._debug = { fetched: true, extracted: true, status: 200 }
            return draft
          }
        }
      } catch (e) {
        console.error('jobins api failed', e)
        // APIで取れない場合はHTML取得へフォールバック
      }
    }
  }

  // jobuddy は管理画面URLだとログイン画面に飛ばされるので、公開ページURLに読み替えて取得する
  if (source === 'jobuddy') url = toJobuddyPublicUrl(url)

  try {
    const { html, status } = await fetchHtml(url)
    if (status >= 400) {
      return { source, sourceUrl: url, _debug: { fetched: true, status, length: html.length, extracted: false, error: `HTTP ${status}`, snippet: plainSnippet(html) } }
    }
    const draft = scrapeFromHtml(source, html, url)
    if (draft._debug) draft._debug.status = status
    return draft
  } catch (e) {
    console.error('scrapeJob failed', e)
    const msg = e instanceof Error ? (e.name === 'AbortError' ? 'タイムアウト（12秒）' : e.message) : 'fetch error'
    return { source, sourceUrl: url, _debug: { fetched: false, extracted: false, error: msg } }
  }
}
