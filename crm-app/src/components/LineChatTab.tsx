'use client'

import { format, parseISO, isSameDay } from 'date-fns'
import { ja } from 'date-fns/locale'
import { MessageCircle } from 'lucide-react'
import type { Customer, History } from '@/types'
import { cn } from '@/lib/utils'

function toDate(d: Date | string | null | undefined): Date | null {
  if (!d) return null
  const x = typeof d === 'string' ? parseISO(d) : d
  return Number.isNaN(x.getTime()) ? null : x
}

/** LINE のメッセージ（受信・送信）の対応履歴か。LINE タブだけに表示し、「すべて」「活動履歴」には出さない */
export function isLineMessageHistory(h: History): boolean {
  return (h.type || '').includes('LINE')
}

/** 対応履歴のうち LINE 関連（受信・送信メッセージと、LINE をきっかけにしたステータス自動更新）だけを返す */
export function filterLineHistory(history: History[]): History[] {
  return history.filter((h) =>
    isLineMessageHistory(h) ||
    ((h.type || '').includes('ステータス') && h.createdBy === 'LINE自動連携')
  )
}

/**
 * 顧客詳細の「LINE」タブ。LINE のやり取りをチャット形式（古い順・日付区切り）で表示する。
 * 受信は左寄せ、送信（将来 CRM から送れるようになったとき。result が「送信」）は右寄せ。
 * LINE をきっかけにしたステータス自動更新は中央の小さなシステム表示にする。
 */
export function LineChatTab({ customer, history }: { customer: Customer; history: History[] }) {
  const contact = customer.lineContact ?? null
  const items = filterLineHistory(history)
    .map((h) => ({ h, at: toDate(h.date) ?? toDate(h.createdAt) ?? new Date(0) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime())

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-xs text-gray-500">
        <MessageCircle size={14} className="text-[#06C755]" />
        {contact ? (
          <span>
            紐づけ済み: <span className="text-gray-800 font-medium">{contact.displayName || '（表示名なし）'}</span>
            {contact.status === 'ブロック' && <span className="ml-2 px-1.5 py-0.5 rounded bg-gray-200 text-gray-600">ブロック中</span>}
          </span>
        ) : (
          <span>LINE 未紐づけ。左の「公式LINE」から友だちを紐づけると、受信メッセージがここに並びます。</span>
        )}
      </div>

      {items.length === 0 ? (
        <div className="py-12 text-center text-gray-400 text-sm">LINE のやり取りはまだありません</div>
      ) : (
        <div className="bg-[#8cabd9]/15 rounded-xl p-3 space-y-2">
          {items.map(({ h, at }, i) => {
            const prev = i > 0 ? items[i - 1].at : null
            const showDay = !prev || !isSameDay(prev, at)
            const isStatus = (h.type || '').includes('ステータス')
            const isSent = h.result === '送信'
            return (
              <div key={h.id}>
                {showDay && (
                  <div className="flex justify-center my-2">
                    <span className="text-[11px] text-gray-600 bg-white/70 rounded-full px-2.5 py-0.5">
                      {format(at, 'yyyy年M月d日(E)', { locale: ja })}
                    </span>
                  </div>
                )}
                {isStatus ? (
                  <div className="flex justify-center">
                    <div className="max-w-[85%] text-[11px] text-gray-700 bg-white/80 border border-white rounded-lg px-3 py-1.5 text-center">
                      <span className="mr-1">🔄</span>ステータス自動更新: <span className="font-medium">{h.result}</span>
                      {h.content && (
                        <p className="text-gray-500 mt-0.5 whitespace-pre-wrap text-left">{h.content.replace(/^.*自動更新しました。\n?/, '')}</p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className={cn('flex items-end gap-1.5', isSent ? 'justify-end' : 'justify-start')}>
                    {isSent && <span className="text-[10px] text-gray-500 mb-1">{format(at, 'HH:mm')}</span>}
                    <div className={cn('max-w-[75%] px-3 py-2 text-sm whitespace-pre-wrap break-words shadow-sm',
                      isSent
                        ? 'bg-[#8de055] text-gray-900 rounded-2xl rounded-br-sm'
                        : 'bg-white text-gray-900 rounded-2xl rounded-bl-sm')}>
                      {h.content || ''}
                    </div>
                    {!isSent && <span className="text-[10px] text-gray-500 mb-1">{format(at, 'HH:mm')}</span>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
