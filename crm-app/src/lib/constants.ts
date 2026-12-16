// 環境変数（NEXT_PUBLIC_ 付き。ビルド時に埋め込まれる）で担当者名を差し替えられる。
// 他社環境・デモ環境では NEXT_PUBLIC_CA_OPTIONS にカンマ区切りで担当CA名を設定する。
// 未設定時は従来どおりの固定リストを使う。
function envList(value: string | undefined): string[] {
  return (value ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

const DEFAULT_CA_OPTIONS = ['安井琢真', '濱野翔', '大田一輝', '岸田拓巳', '岩田珠優', '笠原拓実', '岸正平', '新彩菜', '小宮拓真', '長谷川璃空', '中野太揮']
const DEFAULT_ASSIGNEE_EXTRA = ['Bo川口', 'Bo大川']

const ENV_CA_OPTIONS = envList(process.env.NEXT_PUBLIC_CA_OPTIONS)
// 担当CA以外にタスク担当者として選べる人（アシスタント等）。CA名を環境変数で指定した場合は
// NEXT_PUBLIC_ASSIGNEE_EXTRA で指定した人だけを追加する（未指定なら追加なし）。
const ENV_ASSIGNEE_EXTRA = envList(process.env.NEXT_PUBLIC_ASSIGNEE_EXTRA)

export const CA_OPTIONS = ENV_CA_OPTIONS.length > 0 ? ENV_CA_OPTIONS : DEFAULT_CA_OPTIONS

export const ASSIGNEE_OPTIONS = [
  ...CA_OPTIONS,
  ...(ENV_CA_OPTIONS.length > 0 ? ENV_ASSIGNEE_EXTRA : DEFAULT_ASSIGNEE_EXTRA),
]

// 画面に表示するアプリ名。他社環境では NEXT_PUBLIC_APP_NAME で差し替える。
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || 'おもろいCRM'

export const INFLOW_OPTIONS = ['Lreach', 'Yuras', 'リファラル', 'その他']

export const GENDER_OPTIONS = ['男性', '女性', 'その他']

// 求人マスタの募集状況
export const JOB_STATUS_OPTIONS = ['募集中', '停止', 'クローズ']

// 求人の取得元（Job.source）と画面表示名。
// own    = 自社求人（企業と直接やり取りしている求人。媒体を介さない）
// manual = 手入力（媒体不明・その他）
// それ以外は求人票URLから自動取得できる媒体。
export const JOB_SOURCE_LABELS: Record<string, string> = {
  own: '自社',
  circus: 'サーカス',
  jobins: 'ジョビンズ',
  jobuddy: 'jobuddy',
  manual: '手入力',
}
export const JOB_SOURCE_OPTIONS = Object.keys(JOB_SOURCE_LABELS)
export function jobSourceLabel(source: string | null | undefined): string {
  return source ? (JOB_SOURCE_LABELS[source] ?? source) : ''
}

// 求人提案のステータス（順序＝選考ファネル）
export const PROPOSAL_STATUS_OPTIONS = [
  '提案', '意思確認', '応募', '書類選考', '面接', '内定', '承諾', '辞退', '見送り',
]

// KPI集計で「選考到達」とみなす提案ステータス
export const PROPOSAL_SELECTION_STATUSES = ['応募', '書類選考', '面接', '内定', '承諾']
// 「応募（企業への書類提出）済み」とみなす提案ステータス（選考到達と同じ）。
// 応募日(appliedAt)が未入力でも、ステータスがここに含まれていれば応募済みとして数える。
export const PROPOSAL_APPLIED_STATUSES = PROPOSAL_SELECTION_STATUSES
// 面接前に決着した（面接が実施されなかった）とみなす提案ステータス
export const PROPOSAL_CLOSED_STATUSES = ['辞退', '見送り']
// KPI集計で「面接到達」とみなす提案ステータス
export const PROPOSAL_INTERVIEW_STATUSES = ['面接', '内定', '承諾']
// KPI集計で「内定到達」とみなす提案ステータス
export const PROPOSAL_OFFER_STATUSES = ['内定', '承諾']
// KPI集計で「承諾」とみなす提案ステータス
export const PROPOSAL_ACCEPTED_STATUSES = ['承諾']

// KPI集計で「内定到達」とみなす顧客フェーズ（Customer.status）。
// 顧客フェーズが内定承諾・入社予定・入社済みまで進んでいれば、提案ステータスが「内定」「承諾」に
// 更新されていなくても、その求職者は内定（および選考・面接到達）として数える。
export const CUSTOMER_OFFER_PHASES = ['内定', '承諾', '入社予定', '入社済み']
// KPI集計で「内定承諾」とみなす顧客フェーズ（承諾以降はすべて承諾済み）
export const CUSTOMER_ACCEPTED_PHASES = ['承諾', '入社予定', '入社済み']

// 初回面談から書類提出（応募）までの営業日数がこの値以上ならアラートを出す
export const DOC_SUBMIT_ALERT_BUSINESS_DAYS = 5

// 初回面談は実施済みだが、まだどの求人にも応募していない段階の顧客ステータス。
// 「書類提出が遅れている」アラートはこのステータスの顧客だけを対象にする。
export const DOC_SUBMIT_PENDING_STATUSES = ['面談実施済み', '求人提案中', '応募意思確認中']

// 面談レコード自体が「実施済み」を表す status
export const MEETING_HELD_STATUSES = ['実施', '実施済', '面談実施済み', '完了']

// 初回面談前（面談未実施）とみなす顧客ステータス
export const PRE_INTERVIEW_STATUSES = [
  '新規送客', '初回未対応', '初回連絡済み', '不通', '面談予約済み', '面談キャンセル', 'リスケ調整中',
]

export const TIMING_OPTIONS = ['すぐにでも', '1ヶ月以内', '3ヶ月以内', '半年以内', '1年以内', '時期未定']

export const PREF_OPTIONS = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
  '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県', '海外',
]

// ---------------------------------------------------------------------------
// フェーズ（顧客ステータス）の自動更新（議事録・LINEメッセージからAIで推定）
// ---------------------------------------------------------------------------

// 自動更新で「進める」ことができるステータスの順序（＝選考ファネル）。
// 自動更新はこの並びで前へ進む方向にしか動かさない（後戻りはしない）。
export const PHASE_PIPELINE_ORDER = [
  '新規送客', '初回未対応', '初回連絡済み', '面談予約済み', '面談実施済み',
  '求人提案中', '応募意思確認中', '応募済み', '書類選考中',
  '一次面接予定', '一次面接結果待ち', '最終面接予定', '最終面接結果待ち',
  '内定', '承諾', '入社予定', '入社済み',
]

// 自動更新が触らないステータス。ここにいる顧客は自動では動かさず、ここへも自動では入れない。
// 辞退・失注は本人の意思や失注理由の確認が必要で、入社済みは請求に直結するため人が判断する。
export const PHASE_AUTO_LOCKED = ['辞退', '失注', '入社済み']

// 自動更新の対象外だが「ここから前進するのは可」なステータス（例: 不通 → 面談予約済み）。
// これらへ自動で変更することはしない（キャンセルや離脱は人が判断する）。
export const PHASE_AUTO_SIDE = ['不通', '面談キャンセル', 'リスケ調整中', '長期フォロー']

// AIに渡す各ステータスの意味。判定のブレを減らすため、どの事実があればそのステータスかを明記する
export const PHASE_DEFINITIONS: Record<string, string> = {
  '新規送客': '媒体から送客されたばかりで、まだ連絡していない',
  '初回未対応': '登録済みだが初回連絡がまだ',
  '初回連絡済み': '初回の連絡（電話・メール・LINE）を取った。面談日程はまだ',
  '面談予約済み': '初回面談の日程が確定した',
  '面談実施済み': '初回面談を実施した。まだ求人は提案していない',
  '求人提案中': '具体的な求人（企業名やポジション）を紹介・提案した',
  '応募意思確認中': '提案した求人に応募するかどうか本人に確認している',
  '応募済み': '本人が応募を決め、企業へ書類（履歴書・職務経歴書）を提出した',
  '書類選考中': '企業で書類選考が進行中',
  '一次面接予定': '一次面接の日程が確定した',
  '一次面接結果待ち': '一次面接を受け終え、結果待ち',
  '最終面接予定': '最終面接（二次以降・最終）の日程が確定した',
  '最終面接結果待ち': '最終面接を受け終え、結果待ち',
  '内定': '企業から内定が出た（本人の承諾はまだ）',
  '承諾': '本人が内定を承諾した',
  '入社予定': '入社日が確定した',
  '入社済み': '入社した',
}
