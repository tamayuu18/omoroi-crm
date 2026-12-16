// 顧客詳細の「ヒアリング取込」で貼り付けられたテキストの解析。
//
// 対応している形式:
//  1) Lreach のヒアリングメモ
//       名前 ： 山田 太郎
//       電話番号 ： 09012345678
//       ...
//  2) 面談ヒアリングシート（冒頭に「時期：」「年齢：」などの基本情報、
//     続けて「◼︎転職活動の状況」「◼︎希望条件」のような見出し付きのメモ）
//       時期：すぐにでも
//       年齢：25歳
//       勤務地：京都府、大阪府
//
//       ◼︎転職活動の状況
//       ・履歴書・職務経歴書がまとまってきており…
//       ┗現職を2027年1月まで勤めて…
//
// 冒頭の「キー：値」は顧客項目に、見出し付きのメモは対応履歴（面談）の本文にする。
// メモ本文からも、希望年収・希望職種・現職など顧客項目に入れられるものは拾う
// （貼り付け後の確認画面で修正できる前提の補助的な抽出）。

import { calcAge, normalizeBirthDate } from '@/lib/utils'

export type ParsedHearing = {
  /** 顧客レコードに反映する項目（Customer のカラム名 → 値） */
  fields: Record<string, string>
  /** 対応履歴に残すメモ本文（markdown）。見出し付きメモが無ければ null */
  memo: string | null
}

export const HEARING_FIELD_LABELS: Record<string, string> = {
  name: '氏名', kana: 'フリガナ', gender: '性別', birthDate: '生年月日', age: '年齢',
  education: '最終学歴', phone: '電話番号', email: 'メール',
  area: '居住地', hopeArea: '希望勤務地', job: '現職職種', company: '現職企業',
  salary: '現在年収（万円）', hopeSalary: '希望年収（万円）', hopeJob: '希望職種', timing: '転職希望時期',
}

// 冒頭の「キー：値」行 → 顧客項目
const FIELD_MAP: [RegExp, string][] = [
  [/^(名前|氏名)$/, 'name'],
  [/^(ふりがな|フリガナ)$/, 'kana'],
  [/^性別$/, 'gender'],
  [/^生年月日$/, 'birthDate'],
  [/^年齢$/, 'age'],
  [/^(最終学歴|学歴)$/, 'education'],
  [/^(電話番号|TEL|Tel|tel|電話)$/, 'phone'],
  [/^(アドレス|メール|メールアドレス|email|Email|E-mail)$/, 'email'],
  [/^(所在地|住所|居住地)$/, 'area'],
  // ヒアリングシートの「勤務地」は求職者の希望勤務地
  [/^(希望勤務地|勤務地)$/, 'hopeArea'],
  [/^(現在の職種|現職種|現職職種|職種)$/, 'job'],
  [/^(現職企業|会社名|企業名|現勤務先|現職)$/, 'company'],
  [/^(現在年収|現在の年収|年収)$/, 'salary'],
  [/^希望年収$/, 'hopeSalary'],
  [/^希望職種$/, 'hopeJob'],
  [/^(転職希望時期|転職時期|希望転職時期|時期)$/, 'timing'],
]

// 顧客項目に対応するカラムが無いが、メモの「基本情報」として残すキー
const EXTRA_LABELS: [RegExp, string][] = [
  [/^(状況|就業状況|現在の状況|雇用形態)$/, '就業状況'],
  [/^転職回数$/, '転職回数'],
  [/^(理由|転職理由)$/, '転職理由'],
]

const HEADING_RE = /^[◼︎■▪◾●◆□▶►]+︎?️?\s*(.+)$/u
const KV_RE = /^([^：:]{1,14}?)\s*[：:]\s*(.+)$/

type Section = { title: string; lines: string[] }

/** 「◼︎見出し」で区切られたメモ部分を見出しごとに分ける。見出しが無ければ空配列 */
function splitSections(lines: string[]): { head: string[]; sections: Section[] } {
  const head: string[] = []
  const sections: Section[] = []
  let cur: Section | null = null
  for (const raw of lines) {
    const line = raw.trim()
    const h = line.match(HEADING_RE)
    if (h) {
      cur = { title: h[1].trim(), lines: [] }
      sections.push(cur)
      continue
    }
    if (cur) cur.lines.push(line)
    else head.push(line)
  }
  return { head, sections }
}

// 「・」「┗」で始まるメモ行を markdown の箇条書きにする
function toMarkdownLine(line: string): string {
  if (!line) return ''
  if (/^[┗└⇒→]/.test(line)) return `  - ${line.replace(/^[┗└⇒→]\s*/, '')}`
  if (/^[・･•]/.test(line)) return `- ${line.replace(/^[・･•]\s*/, '')}`
  if (/^[-*]\s/.test(line)) return line
  return line
}

function stripBullet(line: string): string {
  return line.replace(/^[・･•┗└⇒→\-*]\s*/, '').trim()
}

function cleanSalary(v: string): string {
  // 「350万円以上」「約 400万」→ 数値のみ。数字が無ければそのまま
  const m = v.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*万/)
  if (m) return m[1]
  const n = v.replace(/,/g, '').match(/^\s*(\d+)\s*$/)
  return n ? n[1] : v.trim()
}

function cleanAge(v: string): string {
  const m = v.match(/(\d{1,3})/)
  return m ? m[1] : v.trim()
}

/** メモ本文から顧客項目を補助的に拾う（冒頭に無かった項目だけ） */
function extractFromMemo(sections: Section[], fields: Record<string, string>) {
  const set = (key: string, val: string | undefined) => {
    const v = (val ?? '').trim()
    if (v && !fields[key]) fields[key] = v
  }

  const all = sections.flatMap(s => s.lines.map(stripBullet)).filter(Boolean)

  for (let i = 0; i < all.length; i++) {
    const line = all[i]

    // 希望年収は350万円以上。／希望年収：350万円
    const hs = line.match(/希望年収[はが：:]?\s*(?:約)?\s*([\d,]+(?:\.\d+)?)\s*万/)
    if (hs) set('hopeSalary', hs[1].replace(/,/g, ''))

    // 現年収は300万円 ／ 現在年収：300万
    const cs = line.match(/(?:現年収|現在年収|現在の年収)[はが：:]?\s*(?:約)?\s*([\d,]+(?:\.\d+)?)\s*万/)
    if (cs) set('salary', cs[1].replace(/,/g, ''))

    // 職種は宿泊部のフロントデスクを希望されています。／希望職種：フロント
    const hj = line.match(/^(?:希望)?職種[はが]\s*(.+?)を希望/) ?? line.match(/^希望職種[：:は]\s*(.+?)[。]?$/)
    if (hj) set('hopeJob', hj[1])

    // 転職希望時期は「すぐにでも」。
    const tm = line.match(/転職希望時期[はが：:]?\s*[「『]?([^」』。]+)[」』]?/)
    if (tm) set('timing', tm[1])

    // ・3社目（現職）：株式会社○○（△△の子会社）。契約社員。2026年2月〜現在。
    //   ┗特急電車の…アテンダントを担当。
    const cur = line.match(/[（(]現職[）)]\s*[：:]\s*(.+)$/) ?? line.match(/^現職[^：:]*[：:]\s*(.+)$/)
    if (cur) {
      const company = cur[1].split(/[。]/)[0].trim()
      set('company', company)
      const next = all[i + 1] ?? ''
      const job = next.match(/^(.+?)(?:を担当|に従事|として勤務)/)
      if (job) set('job', job[1].replace(/^専属の?/, ''))
    }
  }
}

/** 冒頭の「キー：値」行とメモ部分をまとめて解析する */
export function parseHearingText(text: string): ParsedHearing {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const { head, sections } = splitSections(lines)

  const fields: Record<string, string> = {}
  const basics: [string, string][] = [] // メモの「基本情報」に残す（ラベル, 値）

  for (const line of head) {
    const m = line.match(KV_RE)
    if (!m) continue
    const key = m[1].trim()
    const val = m[2].trim()
    if (!val) continue

    const field = FIELD_MAP.find(([re]) => re.test(key))?.[1]
    if (field) {
      fields[field] = val
      basics.push([HEARING_FIELD_LABELS[field] ?? key, val])
      continue
    }
    const extra = EXTRA_LABELS.find(([re]) => re.test(key))?.[1]
    if (extra) basics.push([extra, val])
  }

  // メモ部分から補助的に拾う
  extractFromMemo(sections, fields)

  // 値の正規化
  if (fields.salary) fields.salary = cleanSalary(fields.salary)
  if (fields.hopeSalary) fields.hopeSalary = cleanSalary(fields.hopeSalary)
  if (fields.age) fields.age = cleanAge(fields.age)
  if (fields.birthDate) {
    const normalized = normalizeBirthDate(fields.birthDate)
    if (normalized) {
      fields.birthDate = normalized
      const age = calcAge(normalized)
      if (age) fields.age = age
    } else {
      delete fields.birthDate
    }
  }

  // メモ本文（見出し付きの部分があるときだけ作る）
  let memo: string | null = null
  if (sections.length > 0) {
    const parts: string[] = []
    if (basics.length > 0) {
      parts.push(['## 基本情報', ...basics.map(([k, v]) => `- ${k}: ${v}`)].join('\n'))
    }
    for (const s of sections) {
      const body = s.lines.map(toMarkdownLine)
      // 連続する空行は1つに
      const compact = body.filter((l, i) => l !== '' || (i > 0 && body[i - 1] !== ''))
      while (compact.length && compact[compact.length - 1] === '') compact.pop()
      parts.push([`## ${s.title}`, ...compact].join('\n'))
    }
    memo = parts.join('\n\n').trim()
  }

  return { fields, memo }
}
