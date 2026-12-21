import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { normalizeCa } from '@/lib/ca'
import { markInterviewHeld } from '@/lib/db'
import { applyPhaseFromText } from '@/lib/phaseInference'
import { listNottaDocs, exportDocText } from '@/lib/googleDrive'
import {
  generateMinutes,
  guessNameFromFileName,
  loadCustomerIndex,
  matchCustomerDetailed,
} from '@/lib/meetingMinutes'
import { isDetailedMinutes, MINUTES_FIRST_HEADING } from '@/lib/minutesFormat'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300 // 秒

/**
 * GET /api/cron/notta
 *
 * Vercel Cron が Authorization: Bearer <CRON_SECRET> を付けて呼び出します。
 * 手元での動作確認用に ?key=<CRON_SECRET> でも実行できます。
 *
 * Nottaフォルダの未処理Googleドキュメントを走査し、対応する顧客の
 * 対応履歴（History, type=議事録）に追加します。
 *
 * 記録する本文は、ドキュメントの文字起こしからAIで生成した詳細議事録です
 * （フォーマットは src/lib/minutesFormat.ts と docs/meeting-minutes-format.md）。
 * Nottaの要約（AI要約）は話題の抜け漏れ確認の参考として渡すだけで、
 * そのまま記録することはありません。文字起こしが無く要約だけのドキュメントは、
 * 要約の内容を落とさずに同じフォーマットへ整形します。
 *
 * 動作確認用のモード（どちらもDBには一切書き込みません）:
 *   ?dry=1 … Driveのファイル一覧だけを返す
 *   ?dry=2 … ファイル名から推定した顧客名と、CRMとの照合結果だけを返す
 *            （文字起こしの取得もAI生成も行わないので速く、費用もかかりません）
 *
 * 過去分の修正モード（以前の実行でNottaの要約のまま・文字起こしのまま記録された
 * 履歴を、新フォーマットの詳細議事録で作り直します）:
 *   ?rewrite=dry … 作り直す対象の一覧だけを返す（書き込みなし）
 *   ?rewrite=1  … 実際に作り直して上書きする
 *   &since=YYYY-MM-DD … 対応日がこの日以降の履歴だけを対象にする（省略時は全件）
 * 本文が新フォーマット（## 面談概要 で始まる）の履歴は対象外です。
 * 1件ごとにAI生成が走るため、時間制限で途中終了したら再実行してください
 * （作り直し済みの履歴は次回スキップされます）。新しい面談から順に処理します。
 *
 * 未処理のドキュメントは新しい面談から順に処理し、時間切れになった分は翌日の実行に
 * 持ち越します（NOTTA_CONCURRENCY 件を並行して処理。既定3、最大8）。
 * ファイル名から顧客を特定できないもの（氏名が無い・姓だけで同姓が複数）は、本文から
 * AIが拾ったフルネーム・メール・電話で照合し直します。作成から NOTTA_DEFERRED_MAX_AGE_DAYS
 * 日（既定14）を過ぎたものは本文照合を行わず未照合として報告だけします。
 *
 * 通常の実行でも、新しいドキュメントの取り込みが終わって時間が残っていれば、
 * 詳細議事録になっていない過去の履歴（文字起こしのまま・要約のまま）を
 * 新しい面談から順に自動で作り直します（1回の実行で最大 NOTTA_AUTO_REWRITE_MAX 件、
 * 既定3件。NOTTA_AUTO_REWRITE=0 で無効）。手動の rewrite モードを待たずに、
 * 日次実行の積み重ねで文字起こしのままの履歴が解消されます。
 *
 * ANTHROPIC_API_KEY が未設定のときは何も記録しません（文字起こしをそのまま
 * 保存すると取り込み済み扱いになり、あとからAI議事録に差し替わらないため）。
 *
 * 二重登録の防止は、履歴本文の末尾に埋め込む `#src:<fileId>` マーカーで行うため、
 * DBのテーブル追加は不要です。
 */
export async function GET(req: NextRequest) {
  // Vercelの実行時間上限（maxDuration=300秒）に達すると504で強制終了され、
  // レスポンスも返せなくなる。上限の少し手前で安全に打ち切り、
  // 途中経過をJSONで返す（処理済み分は保存されているので再実行で続きから進む）。
  const startedAt = Date.now()
  const timeBudgetMs = Number(process.env.CRON_TIME_BUDGET_MS || 240_000)
  const timeLeft = () => timeBudgetMs - (Date.now() - startedAt)

  const secret = process.env.CRON_SECRET
  if (secret) {
    const auth = req.headers.get('authorization') || ''
    const key = req.nextUrl.searchParams.get('key') || ''
    if (auth !== `Bearer ${secret}` && key !== secret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  const folderId = process.env.NOTTA_FOLDER_ID
  if (!folderId) {
    return NextResponse.json({ error: 'NOTTA_FOLDER_ID が未設定です' }, { status: 500 })
  }

  const dry = req.nextUrl.searchParams.get('dry') || ''

  let docs
  try {
    docs = await listNottaDocs(folderId)
  } catch (e: any) {
    const message = String(e?.message || e)
    console.error(`[cron/notta] Drive走査に失敗: ${message.slice(0, 500)}`)
    return NextResponse.json({ error: `Drive走査に失敗: ${message}` }, { status: 500 })
  }

  if (dry === '1') {
    return NextResponse.json({
      status: 'dry-run',
      total: docs.length,
      files: docs.map((d) => ({ id: d.id, name: d.name, createdTime: d.createdTime })),
    })
  }

  // 照合の下見。ファイル名だけを見て、誰に紐づくかを確認する。
  if (dry === '2') {
    const index = await loadCustomerIndex()
    let ok = 0
    let ng = 0
    const files: any[] = []
    for (const doc of docs) {
      const guessed = guessNameFromFileName(doc.name)
      const r = await matchCustomerDetailed(
        { personName: guessed, minutes: '' },
        doc.name,
        index
      )
      if (r.customer) ok++
      else ng++
      files.push({
        file: doc.name,
        推定した顧客名: guessed,
        matched: !!r.customer,
        customer: r.customer?.name || '',
        by: r.by,
        ...(r.note ? { note: r.note } : {}),
      })
    }
    return NextResponse.json({
      status: 'dry-run-match',
      total: docs.length,
      顧客一覧の件数: index.length,
      matched: ok,
      notMatched: ng,
      files,
    })
  }

  // 過去の実行でNottaの要約のまま（または文字起こしのまま）記録された履歴を、
  // 新フォーマットの詳細議事録で作り直す。
  const rewrite = req.nextUrl.searchParams.get('rewrite') || ''
  if (rewrite === '1' || rewrite === 'dry') {
    const apply = rewrite === '1'
    const sinceParam = req.nextUrl.searchParams.get('since') || ''
    const since = sinceParam ? new Date(sinceParam) : null
    if (since && Number.isNaN(since.getTime())) {
      return NextResponse.json({ error: 'since は YYYY-MM-DD 形式で指定してください' }, { status: 400 })
    }

    const nameById = new Map(docs.map((d) => [d.id, d.name]))
    const histories = await prisma.history.findMany({
      where: {
        createdBy: 'Notta自動連携',
        content: { contains: '#src:' },
        ...(since ? { date: { gte: since } } : {}),
      },
      select: { id: true, content: true, name: true, date: true },
      orderBy: { date: 'desc' },
    })

    let updated = 0
    let alreadyOk = 0
    let skippedCount = 0
    let errored = 0
    let timeLimited = false
    const details: any[] = []

    for (const h of histories) {
      const m = (h.content || '').match(/#src:([A-Za-z0-9_-]+)/)
      if (!m) continue
      const fileId = m[1]
      const file = nameById.get(fileId) || fileId
      const date = h.date ? new Date(h.date).toISOString().slice(0, 10) : ''

      // マーカーを除いた現在の本文
      const current = (h.content || '')
        .replace(/<!--\s*#src:[A-Za-z0-9_-]+\s*-->/g, '')
        .trim()

      if (isDetailedMinutes(current)) {
        alreadyOk++
        continue
      }

      if (!apply) {
        updated++
        details.push({ file, customer: h.name, date, 現在の文字数: current.length, updated: false })
        continue
      }

      if (!process.env.ANTHROPIC_API_KEY) {
        skippedCount++
        details.push({ file, customer: h.name, date, skipped: 'ANTHROPIC_API_KEY が未設定のため議事録を生成できません' })
        continue
      }

      // AI生成は1件あたり1分前後かかるため、余裕を持って打ち切る
      if (timeLeft() < 90_000) {
        timeLimited = true
        break
      }

      try {
        const text = await exportDocText(fileId)
        if (!text.trim()) {
          skippedCount++
          details.push({ file, customer: h.name, date, skipped: '本文が空' })
          continue
        }
        const ex = await generateMinutes(file, text)
        await prisma.history.update({
          where: { id: h.id },
          data: { content: `${ex.minutes}\n\n<!-- #src:${fileId} -->` },
        })
        updated++
        details.push({
          file,
          customer: h.name,
          date,
          updated: true,
          source: ex.source,
          文字数: `${current.length} → ${ex.minutes.length}`,
        })
      } catch (e: any) {
        errored++
        details.push({ file, customer: h.name, date, error: String(e?.message || e).slice(0, 500) })
      }
    }

    return NextResponse.json({
      status: apply ? (timeLimited ? 'rewrite-partial' : 'rewrite') : 'rewrite-dry',
      対象履歴: histories.length,
      [apply ? 'updated' : '作り直し対象']: updated,
      alreadyOk,
      skipped: skippedCount,
      errored,
      ...(timeLimited ? { note: '時間制限のため途中で終了しました。再実行すると続きから処理します。' } : {}),
      details,
    })
  }

  // AI生成ができない状態では記録しない。以前は文字起こしをそのまま保存していたが、
  // そのファイルは取り込み済みと判定されて、キー設定後も議事録に差し替わらなかった。
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('[cron/notta] ANTHROPIC_API_KEY が未設定のため、議事録の生成・記録を行いませんでした')
    return NextResponse.json(
      { status: 'error', error: 'ANTHROPIC_API_KEY が未設定のため議事録を生成できません。設定後に再実行してください。', total: docs.length },
      { status: 500 }
    )
  }

  // 取り込み済みのファイルIDを、既存履歴のマーカーから収集（1クエリ）。
  // 議事録本文をすべて取得すると毎日の実行で全議事録が転送されてしまうため、
  // マーカー部分（#src:<fileId>）だけをDB側で抜き出して受け取る。
  const done = new Set<string>()
  const past = await prisma.$queryRaw<{ fileId: string }[]>`
    SELECT (regexp_matches("content", '#src:([A-Za-z0-9_-]+)', 'g'))[1] AS "fileId"
    FROM "History"
    WHERE "createdBy" = 'Notta自動連携' AND "content" LIKE '%#src:%'
  `
  for (const h of past) done.add(h.fileId)

  const index = await loadCustomerIndex()

  let added = 0
  let notMatched = 0
  let skipped = 0
  let errored = 0
  const details: any[] = []

  // 未処理ドキュメントを先に仕分けする（AI・本文取得なしの軽い処理）。
  //   primary  … ファイル名で顧客が特定できたもの。最優先で記録する。
  //   deferred … ファイル名に氏名が無いもの（「Google Meetからの新しいノート」等）。
  //              本文からのAI照合が必要で時間がかかるため、残り時間で処理する。
  // ファイル名に氏名があるのに該当者がいないものは、ここで未照合として報告のみ。
  // 以前は作成日順に全件を順番に処理していたため、照合できない古いファイルの
  // AI処理に時間を使い切り、新しい面談に処理が届かず記録漏れが起きていた。
  type Target = {
    doc: (typeof docs)[number]
    customer: { id: string; name: string; ca: string | null } | null
    by: string
    /** 本文からの照合に回した理由（ファイル名に氏名が無い／姓だけで複数候補 など） */
    why?: string
  }
  const primary: Target[] = []
  const deferred: Target[] = []

  // ファイル名から顧客を特定できないドキュメント（氏名が無い・姓だけで同姓が複数）は、
  // 本文をAIで読んでフルネーム・メール・電話で照合し直す。ただし古いものまで毎晩
  // やり直すと時間を使い切るので、作成から一定日数を過ぎたものは諦めて報告だけにする。
  const deferredMaxAgeDays = Math.max(0, Number(process.env.NOTTA_DEFERRED_MAX_AGE_DAYS || 14))
  const deferredCutoff = Date.now() - deferredMaxAgeDays * 24 * 60 * 60 * 1000
  const tooOldForBodyMatch = (doc: (typeof docs)[number]) => {
    const t = Date.parse(doc.createdTime || '')
    return Number.isFinite(t) && t < deferredCutoff
  }
  const deferOrReport = (doc: (typeof docs)[number], guessedName: string, why: string) => {
    if (tooOldForBodyMatch(doc)) {
      notMatched++
      details.push({
        file: doc.name,
        matched: false,
        推定した顧客名: guessedName,
        note: `${why}（作成から${deferredMaxAgeDays}日以上経過しているため本文からの照合は行いません）`,
      })
      return
    }
    deferred.push({ doc, customer: null, by: '', why })
  }

  for (const doc of docs) {
    if (done.has(doc.id)) {
      skipped++
      continue
    }
    const guessed = guessNameFromFileName(doc.name)
    if (!guessed) {
      deferOrReport(doc, '', 'ファイル名から氏名を取得できません')
      continue
    }
    const pre = await matchCustomerDetailed({ personName: guessed, minutes: '' }, doc.name, index)
    if (!pre.customer) {
      if (pre.ambiguous) {
        // 例: 「伊藤さん面接対策」で伊藤姓が10人。本文のフルネームで絞り込む
        deferOrReport(doc, pre.name, pre.note || '姓だけでは特定できません')
        continue
      }
      notMatched++
      details.push({
        file: doc.name,
        matched: false,
        推定した顧客名: pre.name,
        ...(pre.note ? { note: pre.note } : {}),
      })
      continue
    }
    primary.push({ doc, customer: pre.customer, by: pre.by })
  }

  // 新しい面談から順に処理する。Drive の一覧は作成日時の昇順なので、そのままだと
  // 溜まった未処理分を古い順に消化することになり、直近の面談の議事録がいつまでも
  // 反映されない（時間切れで翌日以降に持ち越されるのは古い面談の方にする）。
  const newestFirst = (a: Target, b: Target) => b.doc.createdTime.localeCompare(a.doc.createdTime)
  primary.sort(newestFirst)
  deferred.sort(newestFirst)

  const targets = [...primary, ...deferred]
  let processed = 0
  let timeLimited = false

  // 1件ずつ直列に処理すると、1回の実行（約4分）で着手できるのは2〜3件が上限で、
  // 面談が1日に3〜4件ある週はいつまでも追いつかず、新しい面談の議事録が
  // 何日も反映されない。AI生成は待ち時間が大半なので、数件を並行して進める。
  const concurrency = Math.min(8, Math.max(1, Number(process.env.NOTTA_CONCURRENCY || 3)))
  let cursor = 0

  const processOne = async (t: Target) => {
    const doc = t.doc
    try {
      let customer = t.customer
      let by = t.by

      const text = await exportDocText(doc.id)
      if (!text.trim()) {
        skipped++
        details.push({ file: doc.name, skipped: '本文が空' })
        return
      }

      // 文字起こしから詳細議事録を生成する（Nottaの要約は参考情報として渡す）。
      // 以前はここでNottaの要約をそのまま本文にしていたため、議事録が数行の
      // 要約だけになっていた。
      const ex = await generateMinutes(doc.name, text)

      // ファイル名に氏名が無かった場合（「Google Meetからの新しいノート」など）は、
      // 本文から拾った氏名・メール・電話で照合する。
      if (!customer) {
        const post = await matchCustomerDetailed(ex, doc.name, index)
        if (!post.customer) {
          notMatched++
          details.push({
            file: doc.name,
            matched: false,
            推定した顧客名: post.name || ex.personName || '',
            note: `本文からも特定できません（${post.note || ''}${t.why ? `／ファイル名: ${t.why}` : ''}）`,
          })
          return
        }
        customer = post.customer
        by = post.by
      }

      const content = `${ex.minutes}\n\n<!-- #src:${doc.id} -->`

      await prisma.history.create({
        data: {
          customerId: customer.id,
          name: customer.name,
          ca: normalizeCa(customer.ca || ''),
          date: new Date(),
          type: '議事録',
          result: ex.result || '',
          content,
          nextContent: ex.nextAction || '',
          nextDeadline: ex.nextDeadline ? new Date(ex.nextDeadline) : null,
          createdBy: 'Notta自動連携',
        },
      })

      await prisma.customer.update({
        where: { id: customer.id },
        data: {
          lastContact: new Date(),
          ...(ex.nextAction ? { nextAction: ex.nextAction } : {}),
          ...(ex.nextDeadline ? { nextDeadline: new Date(ex.nextDeadline) } : {}),
        },
      })

      // 議事録が付いた＝面談は実施済み。まだ実施前のステータスなら進める
      await markInterviewHeld(customer.id)

      // 議事録の内容（求人を提案した・応募書類を出した・面接日が決まった等）から、
      // さらに進んだフェーズが読み取れれば自動で進める（前進のみ・離脱系は人が判断）
      const phase = await applyPhaseFromText({ customerId: customer.id, source: '議事録', text: ex.minutes })

      done.add(doc.id)
      added++
      details.push({
        file: doc.name,
        matched: true,
        customer: customer.name,
        by,
        source: ex.source,
        フェーズ: phase.applied
          ? `${phase.from} → ${phase.to}`
          : `変更なし（${phase.reason}）`,
      })
    } catch (e: any) {
      errored++
      const message = String(e?.message || e).slice(0, 500)
      // cron の応答は Vercel のダッシュボードからは見えないので、原因をログにも残す
      console.error(`[cron/notta] 失敗: ${doc.name}: ${message}`)
      details.push({ file: doc.name, error: message })
    }
  }

  const worker = async () => {
    while (cursor < targets.length) {
      // 詳細議事録のAI生成は1件あたり1分前後かかるため、余裕を持って打ち切る
      if (timeLeft() < 90_000) {
        timeLimited = true
        return
      }
      const t = targets[cursor++]
      processed++
      await processOne(t)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker))

  const remaining = targets.length - processed

  // 新しいドキュメントの取り込みが終わって時間が残っていれば、詳細議事録に
  // なっていない過去の履歴（文字起こしのまま・Notta要約のまま）を新しい面談から
  // 順に作り直す。手動の rewrite モードと同じ処理を、日次実行の余り時間で少しずつ行う。
  const autoRewrite = process.env.NOTTA_AUTO_REWRITE !== '0'
  const autoRewriteMax = Math.max(0, Number(process.env.NOTTA_AUTO_REWRITE_MAX || 3))
  let rewritten = 0
  let rewriteErrored = 0
  let rewriteRemaining = 0
  const rewriteDetails: any[] = []
  if (autoRewrite && autoRewriteMax > 0 && !timeLimited) {
    try {
      // 本文全体を転送しないよう、必要な列とマーカー部分だけをDB側で抜き出す
      const pending = await prisma.$queryRaw<
        { id: string; name: string; date: Date | null; fileId: string; len: number }[]
      >`
        SELECT "id", "name", "date",
               (regexp_matches("content", '#src:([A-Za-z0-9_-]+)'))[1] AS "fileId",
               length("content")::int AS "len"
        FROM "History"
        WHERE "createdBy" = 'Notta自動連携'
          AND "content" LIKE '%#src:%'
          AND ltrim("content") NOT LIKE ${`${MINUTES_FIRST_HEADING}%`}
        ORDER BY "date" DESC
        LIMIT ${autoRewriteMax + 1}
      `
      rewriteRemaining = pending.length
      const nameById = new Map(docs.map((d) => [d.id, d.name]))

      for (const h of pending.slice(0, autoRewriteMax)) {
        if (timeLeft() < 90_000) break
        const file = nameById.get(h.fileId) || h.fileId
        const date = h.date ? new Date(h.date).toISOString().slice(0, 10) : ''
        try {
          const text = await exportDocText(h.fileId)
          if (!text.trim()) {
            rewriteDetails.push({ file, customer: h.name, date, skipped: '本文が空' })
            continue
          }
          const ex = await generateMinutes(file, text)
          await prisma.history.update({
            where: { id: h.id },
            data: { content: `${ex.minutes}\n\n<!-- #src:${h.fileId} -->` },
          })
          rewritten++
          rewriteRemaining--
          rewriteDetails.push({ file, customer: h.name, date, source: ex.source, 文字数: `${h.len} → ${ex.minutes.length}` })
        } catch (e: any) {
          rewriteErrored++
          rewriteDetails.push({ file, customer: h.name, date, error: String(e?.message || e).slice(0, 500) })
        }
      }
    } catch (e: any) {
      rewriteErrored++
      rewriteDetails.push({ error: `作り直し対象の取得に失敗: ${String(e?.message || e).slice(0, 500)}` })
    }
  }

  const summaryJson = {
    status: timeLimited ? 'partial' : 'ok',
    total: docs.length,
    added,
    notMatched,
    skipped,
    errored,
    ...(timeLimited
      ? {
          残り: remaining,
          note: `時間制限のため途中で終了しました（未処理 ${remaining} 件）。再実行すると続きから処理します。`,
        }
      : {}),
    details,
    ...(autoRewrite
      ? {
          過去履歴の作り直し: {
            rewritten,
            errored: rewriteErrored,
            // 作り直しがまだ必要な履歴の件数（上限+1件までしか数えないため「以上」）
            未対応: rewriteRemaining > autoRewriteMax ? `${autoRewriteMax}件以上` : rewriteRemaining,
            details: rewriteDetails,
          },
        }
      : {}),
  }

  // Vercelのログで実行結果を確認できるように要点を出力する
  for (const d of details) {
    if (d.matched === false) {
      console.warn(`[cron/notta] 未照合: ${d.file}（推定した顧客名: ${d.推定した顧客名 || '-'}）${d.note ? ` ${d.note}` : ''}`)
    }
  }
  for (const d of rewriteDetails) {
    if (d.error) console.error(`[cron/notta] 作り直し失敗: ${d.file || ''}: ${d.error}`)
  }
  console.log(
    `[cron/notta] status=${summaryJson.status} total=${docs.length} added=${added} notMatched=${notMatched} skipped=${skipped} errored=${errored} targets=${targets.length}(byName=${primary.length} byBody=${deferred.length}) processed=${processed}${timeLimited ? ` remaining=${remaining}` : ''} rewritten=${rewritten} rewriteErrored=${rewriteErrored}`
  )

  return NextResponse.json(summaryJson)
}
