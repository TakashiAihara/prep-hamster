import { beforeAll, beforeEach, expect, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { locations, stockEvents, stocks } from "@prep-hamster/db"
import { createApp } from "../src/app"
import { seedGroupWithMembership, seedItem, seedLocation, seedStock, seedUser } from "./seed"
import { ensureMigrated, testDb, truncateAll } from "./setup"
import { bearer, e2eAuth } from "./auth-helper"
import { holdStockEventsTable, holdStockRow, waitForLockWaiters } from "./lock-helper"

beforeAll(async () => {
  await ensureMigrated()
})

beforeEach(async () => {
  await truncateAll()
})

async function setup(quantity: number) {
  const userId = await seedUser()
  const groupId = await seedGroupWithMembership(userId, "Home")
  const locationId = await seedLocation(groupId, "Pantry")
  const itemId = await seedItem(groupId, "Apple")
  const stockId = await seedStock(groupId, itemId, locationId, quantity)
  const app = createApp({ db: testDb, auth: e2eAuth })
  const auth = await bearer(userId)
  const remove = () =>
    app.request(`/v1/stocks/${stockId}`, { method: "DELETE", headers: { authorization: auth } })
  const move = (toLocationId: string) =>
    app.request(`/v1/stocks/${stockId}/move`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify({ toLocationId }),
    })
  const patch = (body: Record<string, unknown>) =>
    app.request(`/v1/stocks/${stockId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify(body),
    })
  const create = (overrides: Record<string, unknown> = {}) =>
    app.request("/v1/stocks", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify({
        groupId,
        itemId,
        locationId,
        quantity: 1,
        unit: "個",
        useByDate: null,
        bestBeforeDate: null,
        openedAt: null,
        note: null,
        ...overrides,
      }),
    })
  const removeLocation = (targetLocationId: string) =>
    app.request(`/v1/locations/${targetLocationId}`, {
      method: "DELETE",
      headers: { authorization: auth },
    })
  const addLocation = (name: string) => seedLocation(groupId, name)
  const post = (action: "consume" | "discard", quantityDelta: number, eventId?: string) =>
    app.request(`/v1/stocks/${stockId}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify(eventId ? { quantityDelta, eventId } : { quantityDelta }),
    })
  return {
    stockId,
    groupId,
    itemId,
    locationId,
    post,
    remove,
    move,
    patch,
    create,
    removeLocation,
    addLocation,
  }
}

async function quantityOf(stockId: string) {
  const [row] = await testDb.select().from(stocks).where(eq(stocks.id, stockId))
  return row?.quantity
}

async function deletedAtOf(stockId: string) {
  const [row] = await testDb.select().from(stocks).where(eq(stocks.id, stockId))
  return row?.deletedAt
}

async function locationOf(stockId: string) {
  const [row] = await testDb.select().from(stocks).where(eq(stocks.id, stockId))
  return row?.locationId
}

async function eventsOf(stockId: string) {
  return testDb.select().from(stockEvents).where(eq(stockEvents.stockId, stockId))
}

// 在庫の行を押さえて、全部が数量を読んだ後の更新で待たせてから放す。
// 読んだ数量から計算した値を書き戻す作りだと、後の 1 本が先の減算を上書きする。
// 1 本ずつ待ち行列に入れるので、行ロックを取る順は配列の順になる
async function race(stockId: string, requests: Array<() => Response | Promise<Response>>) {
  const lock = await holdStockRow(stockId)
  const pending: Array<Response | Promise<Response>> = []
  try {
    for (const send of requests) {
      pending.push(send())
      // oxlint-disable-next-line no-await-in-loop -- 順に並べるため 1 本ずつ待つ
      await waitForLockWaiters(pending.length)
    }
  } finally {
    await lock.release()
  }
  return Promise.all(pending)
}

test("two concurrent consumes both subtract their quantity", async () => {
  const { stockId, post } = await setup(10)

  const responses = await race(stockId, [() => post("consume", 3), () => post("consume", 4)])

  expect(responses.map((r) => r.status)).toEqual([200, 200])
  expect(await quantityOf(stockId)).toBe(3)
  expect(await eventsOf(stockId)).toHaveLength(2)
})

test("a concurrent consume and discard both subtract their quantity", async () => {
  const { stockId, post } = await setup(10)

  const responses = await race(stockId, [() => post("consume", 2), () => post("discard", 5)])

  expect(responses.map((r) => r.status)).toEqual([200, 200])
  expect(await quantityOf(stockId)).toBe(3)
  expect(await eventsOf(stockId)).toHaveLength(2)
})

test("each response returns the quantity left after its own subtraction", async () => {
  const { stockId, post } = await setup(10)

  const responses = await race(stockId, [() => post("consume", 3), () => post("consume", 4)])

  const quantities = (await Promise.all(responses.map((r) => r.json()))) as Array<{
    stock: { quantity: number }
  }>
  // race() は配列の順に通すので、3 を引いた残り 7、続けて 4 を引いた残り 3
  expect(quantities.map((b) => b.stock.quantity)).toEqual([7, 3])
})

test("when concurrent consumes together exceed the stock, only the ones that fit are applied", async () => {
  const { stockId, post } = await setup(5)

  const responses = await race(stockId, [() => post("consume", 3), () => post("consume", 3)])

  expect(responses.map((r) => r.status)).toEqual([200, 422])
  const rejected = responses.find((r) => r.status === 422)
  if (!rejected) throw new Error("no rejected response")
  expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe(
    "INSUFFICIENT_QUANTITY",
  )
  expect(await quantityOf(stockId)).toBe(2)
  expect(await eventsOf(stockId)).toHaveLength(1)
})

// 削除する側が行を押さえたまま削除を済ませ、要求は早期チェック (まだ削除前に見える) を通ってから待たされる
async function raceAgainstDelete(stockId: string, send: () => Response | Promise<Response>) {
  const held = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<void>()
  const deleter = testDb.transaction(async (tx) => {
    await tx.execute(sql`select id from stocks where id = ${stockId} for update`)
    await tx.execute(sql`update stocks set deleted_at = now() where id = ${stockId}`)
    taken.resolve()
    await held.promise
  })
  await Promise.race([taken.promise, deleter])
  const pending = send()
  try {
    await waitForLockWaiters(1)
  } finally {
    held.resolve()
    await deleter
  }
  return pending
}

// 移動先 / PATCH の変更先の location を消す側が行を押さえたまま削除を済ませ、
// 要求は早期チェック (まだ削除前に見える) を通ってから transaction 内の確認で待たされる。
// 確認が transaction の外にあると、消えたはずの location を有効と見なしてしまう。
async function raceAgainstLocationDelete(
  locationId: string,
  send: () => Response | Promise<Response>,
) {
  const held = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<void>()
  const deleter = testDb.transaction(async (tx) => {
    await tx.execute(sql`select id from locations where id = ${locationId} for update`)
    await tx.execute(sql`update locations set deleted_at = now() where id = ${locationId}`)
    taken.resolve()
    await held.promise
  })
  await Promise.race([taken.promise, deleter])
  const pending = send()
  try {
    await waitForLockWaiters(1, "locations")
  } finally {
    held.resolve()
    await deleter
  }
  return pending
}

// Soft-deleting an item does not update its key, so the raw delete uses NO KEY UPDATE;
// the insert's foreign-key check would not wait for that lock by itself.
async function raceAgainstItemDelete(itemId: string, send: () => Response | Promise<Response>) {
  const held = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<void>()
  const deleter = testDb.transaction(async (tx) => {
    await tx.execute(sql`select id from items where id = ${itemId} for no key update`)
    await tx.execute(sql`update items set deleted_at = now() where id = ${itemId}`)
    taken.resolve()
    await held.promise
  })
  await Promise.race([taken.promise, deleter])
  const pending = send()
  try {
    await waitForLockWaiters(1, "items")
  } finally {
    held.resolve()
    await deleter
  }
  return pending
}

test("a consume that loses the race to a delete returns 404 without recording an event", async () => {
  const { stockId, post } = await setup(10)

  const res = await raceAgainstDelete(stockId, () => post("consume", 3))

  expect(res.status).toBe(404)
  expect(await eventsOf(stockId)).toHaveLength(0)
  expect(await quantityOf(stockId)).toBe(10)
})

test("a discard that loses the race to a delete returns 404 without recording an event", async () => {
  const { stockId, post } = await setup(10)

  const res = await raceAgainstDelete(stockId, () => post("discard", 3))

  expect(res.status).toBe(404)
  expect(await eventsOf(stockId)).toHaveLength(0)
  expect(await quantityOf(stockId)).toBe(10)
})

test("when concurrent discards together exceed the stock, only the ones that fit are applied", async () => {
  const { stockId, post } = await setup(5)

  const responses = await race(stockId, [() => post("discard", 3), () => post("discard", 3)])

  expect(responses.map((r) => r.status)).toEqual([200, 422])
  const rejected = responses[1]
  if (!rejected) throw new Error("no rejected response")
  expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe(
    "INSUFFICIENT_QUANTITY",
  )
  expect(await quantityOf(stockId)).toBe(2)
  expect(await eventsOf(stockId)).toHaveLength(1)
})

test("a resend that finds the stock already too low after the race is answered from the record", async () => {
  // 5 に同じ eventId の消費 4 が 2 本。後の 1 本は残量 1 で更新できないが、正しい再送なので記録済みの結果を返す
  const eventId = "3f2e1d0c-9b8a-4c7d-8e6f-5a4b3c2d1e0f"
  const { stockId, post } = await setup(5)

  const responses = await race(stockId, [
    () => post("consume", 4, eventId),
    () => post("consume", 4, eventId),
  ])

  expect(responses.map((r) => r.status)).toEqual([200, 200])
  const bodies = (await Promise.all(responses.map((r) => r.json()))) as Array<{
    event: { id: string }
    stock: { quantity: number }
  }>
  expect(bodies.map((b) => b.event.id)).toEqual([eventId, eventId])
  expect(bodies.map((b) => b.stock.quantity)).toEqual([1, 1])
  expect(await quantityOf(stockId)).toBe(1)
  expect(await eventsOf(stockId)).toHaveLength(1)
})

test("a discard resend that finds the stock already too low after the race is answered from the record", async () => {
  const eventId = "4a3b2c1d-0e9f-4a8b-9c7d-6e5f4a3b2c1d"
  const { stockId, post } = await setup(5)

  const responses = await race(stockId, [
    () => post("discard", 4, eventId),
    () => post("discard", 4, eventId),
  ])

  expect(responses.map((r) => r.status)).toEqual([200, 200])
  const bodies = (await Promise.all(responses.map((r) => r.json()))) as Array<{
    event: { id: string }
    stock: { quantity: number }
  }>
  expect(bodies.map((b) => b.event.id)).toEqual([eventId, eventId])
  expect(bodies.map((b) => b.stock.quantity)).toEqual([1, 1])
  expect(await quantityOf(stockId)).toBe(1)
  expect(await eventsOf(stockId)).toHaveLength(1)
})

test("a delete that waits behind a consume discards only what the consume left", async () => {
  // 削除は消費より前に数量 10 を読んでいるが、廃棄として残すのは消費後の 7
  const { stockId, post, remove } = await setup(10)

  const statuses = (await race(stockId, [() => post("consume", 3), () => remove()])).map(
    (r) => r.status,
  )

  expect(statuses).toEqual([200, 204])
  expect(await deletedAtOf(stockId)).toBeInstanceOf(Date)
  const events = await eventsOf(stockId)
  expect(events.map((e) => [e.eventType, e.quantityDelta]).toSorted()).toEqual([
    ["CONSUME", -3],
    ["DISCARD", -7],
  ])
})

test("a delete that waits behind a consume emptying the stock records no discard", async () => {
  const { stockId, post, remove } = await setup(10)

  const statuses = (await race(stockId, [() => post("consume", 10), () => remove()])).map(
    (r) => r.status,
  )

  expect(statuses).toEqual([200, 204])
  expect(await deletedAtOf(stockId)).toBeInstanceOf(Date)
  const events = await eventsOf(stockId)
  expect(events.map((e) => [e.eventType, e.quantityDelta])).toEqual([["CONSUME", -10]])
})

test("two concurrent deletes record a single discard event", async () => {
  const { stockId, remove } = await setup(10)

  const responses = await race(stockId, [() => remove(), () => remove()])

  expect(responses.map((r) => r.status)).toEqual([204, 404])
  const events = await eventsOf(stockId)
  expect(events.map((e) => [e.eventType, e.quantityDelta])).toEqual([["DISCARD", -10]])
})

test("two concurrent moves record the location each move actually left", async () => {
  const { stockId, locationId, move, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")
  const shelf = await addLocation("Shelf")

  const responses = await race(stockId, [() => move(fridge), () => move(shelf)])

  expect(responses.map((r) => r.status)).toEqual([200, 200])
  const events = await eventsOf(stockId)
  expect(events.map((e) => [e.fromLocationId, e.toLocationId]).toSorted()).toEqual(
    [
      [locationId, fridge],
      [fridge, shelf],
    ].toSorted(),
  )
  expect(await locationOf(stockId)).toBe(shelf)
})

test("a move that loses the race to a delete returns 404 without recording an event", async () => {
  const { stockId, locationId, move, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  const res = await raceAgainstDelete(stockId, () => move(fridge))

  expect(res.status).toBe(404)
  expect(await eventsOf(stockId)).toHaveLength(0)
  expect(await locationOf(stockId)).toBe(locationId)
})

test("two concurrent moves to the same location record one move and reject the other", async () => {
  const { stockId, move, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  const responses = await race(stockId, [() => move(fridge), () => move(fridge)])

  expect(responses.map((r) => r.status)).toEqual([200, 422])
  const rejected = responses.find((r) => r.status === 422)
  if (!rejected) throw new Error("no rejected response")
  expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("MOVE_NOOP")
  expect(await eventsOf(stockId)).toHaveLength(1)
  expect(await locationOf(stockId)).toBe(fridge)
})

test.each(["move-first", "consume-first"] as const)(
  "a move and a consume on the same stock both apply (%s)",
  async (order) => {
    const { stockId, locationId, post, move, addLocation } = await setup(10)
    const fridge = await addLocation("Fridge")
    const requests = [() => move(fridge), () => post("consume", 3)]
    if (order === "consume-first") requests.reverse()

    const responses = await race(stockId, requests)

    expect(responses.map((r) => r.status)).toEqual([200, 200])
    expect(await quantityOf(stockId)).toBe(7)
    expect(await locationOf(stockId)).toBe(fridge)
    const events = await eventsOf(stockId)
    expect(events.map((e) => [e.eventType, e.quantityDelta, e.fromLocationId]).toSorted()).toEqual([
      ["CONSUME", -3, null],
      ["MOVE", 0, locationId],
    ])
  },
)

test("a patch that loses the race to a delete returns 404 without updating the stock", async () => {
  const { stockId, patch } = await setup(10)

  const res = await raceAgainstDelete(stockId, () => patch({ unit: "箱" }))

  expect(res.status).toBe(404)
  const [row] = await testDb.select().from(stocks).where(eq(stocks.id, stockId))
  expect(row?.unit).toBe("個")
})

test("a patch that changes location loses the race to a location delete", async () => {
  const { stockId, locationId, patch, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  const res = await raceAgainstLocationDelete(fridge, () => patch({ locationId: fridge }))

  expect(res.status).toBe(422)
  const body = (await res.json()) as { error: { code: string } }
  expect(body.error.code).toBe("LOCATION_GROUP_MISMATCH")
  expect(await locationOf(stockId)).toBe(locationId)
})

test("a move to a location deleted mid-flight returns 422 without recording an event", async () => {
  const { stockId, locationId, move, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  const res = await raceAgainstLocationDelete(fridge, () => move(fridge))

  expect(res.status).toBe(422)
  const body = (await res.json()) as { error: { code: string } }
  expect(body.error.code).toBe("LOCATION_GROUP_MISMATCH")
  expect(await locationOf(stockId)).toBe(locationId)
  expect(await eventsOf(stockId)).toHaveLength(0)
})

test("a create that loses the race to a location delete returns 422 without creating the stock", async () => {
  const { create, addLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  const res = await raceAgainstLocationDelete(fridge, () => create({ locationId: fridge }))

  expect(res.status).toBe(422)
  const body = (await res.json()) as { error: { code: string } }
  expect(body.error.code).toBe("LOCATION_GROUP_MISMATCH")
  const rows = await testDb.select().from(stocks).where(eq(stocks.locationId, fridge))
  expect(rows).toHaveLength(0)
})

test("a create that loses the race to an item delete returns 422 without creating the stock", async () => {
  const { groupId, create } = await setup(10)
  const reserveItemId = await seedItem(groupId, "Reserve Beans")

  const res = await raceAgainstItemDelete(reserveItemId, () => create({ itemId: reserveItemId }))

  expect(res.status).toBe(422)
  const body = (await res.json()) as { error: { code: string } }
  expect(body.error.code).toBe("ITEM_GROUP_MISMATCH")
  const rows = await testDb.select().from(stocks).where(eq(stocks.itemId, reserveItemId))
  expect(rows).toHaveLength(0)
})

test("a location delete that waits behind a move into the location rejects as in use", async () => {
  const { stockId, move, addLocation, removeLocation } = await setup(10)
  const fridge = await addLocation("Fridge")

  // A move holds the target location lock while it waits to insert its event. Starting
  // the delete in that window forces it to re-check references after the move commits.
  const tableLock = await holdStockEventsTable()
  const movePending = move(fridge)
  let deletePending: Response | Promise<Response> | undefined
  try {
    await waitForLockWaiters(1, "stock_events")
    deletePending = removeLocation(fridge)
    await waitForLockWaiters(1, "locations")
  } finally {
    await tableLock.release()
  }
  if (!deletePending) throw new Error("delete request was not sent")

  const [moveRes, deleteRes] = await Promise.all([movePending, deletePending])

  expect(moveRes.status).toBe(200)
  expect(deleteRes.status).toBe(422)
  const body = (await deleteRes.json()) as { error: { code: string } }
  expect(body.error.code).toBe("LOCATION_IN_USE")
  expect(await locationOf(stockId)).toBe(fridge)
  const [location] = await testDb.select().from(locations).where(eq(locations.id, fridge))
  expect(location?.deletedAt).toBeNull()
})
