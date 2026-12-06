// expiry-notify が notification_settings の行が無いユーザーに使う既定。
// 設定を読む API が無い間は、ホームのサマリも同じ既定に合わせる。
export const EXPIRING_SOON_DAYS = 7

const JST_OFFSET_MS = 9 * 60 * 60 * 1000

// date 型にはタイムゾーンが無いので、expiry-notify と同じく JST の暦日で考える。
// JST は通年 UTC+9 で DST が無いため、offset の加算で求められる。
export function todayInJst(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

export function addDaysToIsoDate(date: string, days: number): string {
  const parts = date.split("-").map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) {
    throw new Error(`invalid ISO date: ${date}`)
  }
  const [year, month, day] = parts as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

export function expiryWindow(now: Date = new Date()): { today: string; before: string } {
  const today = todayInJst(now)
  return { today, before: addDaysToIsoDate(today, EXPIRING_SOON_DAYS) }
}

// expiry-notify の LEAST(use_by_date, best_before_date) と同じく、null を無視して早い方を期限にする。
export function expiryDeadline(row: {
  useByDate: string | null
  bestBeforeDate: string | null
}): string | null {
  if (row.useByDate === null) return row.bestBeforeDate
  if (row.bestBeforeDate === null) return row.useByDate
  return row.useByDate < row.bestBeforeDate ? row.useByDate : row.bestBeforeDate
}

// expiry-notify の対象条件: 数量が残っていて、早い方の期限日が today から before までに入る。
// API は期限日当日を期限切れとして除くので、expiringBefore は上限だけに使い、下限と数量はここで裁く。
export function isExpiringStockRow(
  row: { quantity: number; useByDate: string | null; bestBeforeDate: string | null },
  today: string,
  before: string,
): boolean {
  if (row.quantity <= 0) return false
  const deadline = expiryDeadline(row)
  return deadline !== null && deadline >= today && deadline <= before
}

// 通知と同じく期限の早い順に出す。API の一覧は useByDate → bestBeforeDate 順なので、
// 両方の日付がある行ではサマリ側で並べ直す。
export function sortExpiringStockRows<
  T extends { useByDate: string | null; bestBeforeDate: string | null },
>(rows: T[]): T[] {
  // oxlint-disable-next-line unicorn/no-array-sort -- Hermes lacks Array#toSorted; the copy keeps the input untouched
  return [...rows].sort((a, b) => {
    const da = expiryDeadline(a)
    const db = expiryDeadline(b)
    if (da === db) return 0
    if (da === null) return 1
    if (db === null) return -1
    return da < db ? -1 : 1
  })
}
