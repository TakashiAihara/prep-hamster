import { sql } from "drizzle-orm"
import { testDb } from "./setup"

// 別の接続で在庫の行を FOR UPDATE で押さえ、release で放して commit まで待つ
export async function holdStockRow(stockId: string) {
  const held = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<void>()
  const locker = testDb.transaction(async (tx) => {
    await tx.execute(sql`select id from stocks where id = ${stockId} for update`)
    taken.resolve()
    await held.promise
  })
  // 押さえる前に transaction が失敗したら、待ち続けずにその失敗を返す
  await Promise.race([taken.promise, locker])
  return {
    release: async () => {
      held.resolve()
      await locker
    },
  }
}

// Holds stock_events inserts behind a table lock until release commits the locker transaction.
export async function holdStockEventsTable() {
  const held = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<void>()
  const locker = testDb.transaction(async (tx) => {
    await tx.execute(sql`lock table stock_events in exclusive mode`)
    taken.resolve()
    await held.promise
  })
  // Surface setup failures instead of waiting forever for a lock that was never taken.
  await Promise.race([taken.promise, locker])
  return {
    release: async () => {
      held.resolve()
      await locker
    },
  }
}

export async function waitForLockWaiters(
  count: number,
  table: "stocks" | "locations" | "items" | "stock_events" = "stocks",
) {
  // 待ちの数が揃うまで順に見に行くポーリングなので、ループの中で待つ
  // bun のテスト timeout (5 秒) より先に諦め、finally でロックを放せるよう 3 秒で打ち切る
  for (let i = 0; i < 60; i++) {
    // oxlint-disable-next-line no-await-in-loop
    const rows = (await testDb.execute(
      // Count only waiters in this database whose statements write to or lock rows in the target table.
      sql`select count(*)::int as n from pg_stat_activity
          where wait_event_type = 'Lock' and datname = current_database()
            and (query ilike ${`update "${table}"%`}
              or query ilike ${`insert into "${table}"%`}
              or (query ilike ${`select %from "${table}"%`}
                and (query ilike '% for update' or query ilike '% for no key update')))`,
    )) as unknown as Array<{ n: number }>
    if ((rows[0]?.n ?? 0) >= count) return
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`lock waiters did not reach ${count}`)
}
