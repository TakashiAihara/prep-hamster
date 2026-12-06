import { expect, test } from "bun:test"
import type { ApiClient } from "@prep-hamster/api-client"
import { isExpired, loadStockRows } from "../stock-join"

test("isExpired is true on or after the use-by / best-before date and false before it", () => {
  const today = "2026-10-25"
  const base = { useByDate: null, bestBeforeDate: null }
  expect(isExpired(base, today)).toBe(false)
  expect(isExpired({ ...base, useByDate: "2026-10-25" }, today)).toBe(true)
  expect(isExpired({ ...base, useByDate: "2026-10-26" }, today)).toBe(false)
  expect(isExpired({ ...base, bestBeforeDate: "2026-10-25" }, today)).toBe(true)
  expect(isExpired({ ...base, bestBeforeDate: "2026-10-26" }, today)).toBe(false)
  expect(isExpired({ useByDate: "2027-01-01", bestBeforeDate: "2026-10-01" }, today)).toBe(true)
})

const GROUP = "55555555-5555-4555-8555-555555555555"
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const stockDto = (id: string, quantity: number) => ({
  id,
  itemId: "i1",
  locationId: "l1",
  quantity,
  unit: "個",
  useByDate: null,
  bestBeforeDate: null,
})

type StockQuery = {
  groupId?: string
  includeExpired?: string
  includeEmpty?: string
  expiringBefore?: string
}

function fakeListClient(
  over: {
    stocks?: (query: StockQuery) => Response
    items?: () => Response
    locations?: () => Response
    categories?: () => Response
  } = {},
) {
  const stockQueries: StockQuery[] = []
  const queries: {
    items?: unknown
    locations?: unknown
    categories?: unknown
  } = {}
  const client = {
    v1: {
      stocks: {
        $get: async (args: { query: StockQuery }) => {
          stockQueries.push(args.query)
          return (
            over.stocks?.(args.query) ??
            json({
              stocks: args.query.expiringBefore
                ? [
                    { ...stockDto("expired", 1), useByDate: "2026-12-28" },
                    { ...stockDto("today", 1), useByDate: "2026-12-29" },
                    { ...stockDto("soon", 1), useByDate: "2027-01-02" },
                    { ...stockDto("after", 1), useByDate: "2027-01-06" },
                    { ...stockDto("empty", 0), useByDate: "2027-01-02" },
                  ]
                : [stockDto("alive", 2), stockDto("used-up", 0), stockDto("expired", 1)],
            })
          )
        },
      },
      items: {
        $get: async (args: { query: unknown }) => {
          queries.items = args.query
          return over.items?.() ?? json({ items: [{ id: "i1", name: "Tomato", categoryId: "c1" }] })
        },
      },
      locations: {
        $get: async (args: { query: unknown }) => {
          queries.locations = args.query
          return over.locations?.() ?? json({ locations: [{ id: "l1", name: "Pantry" }] })
        },
      },
      categories: {
        $get: async (args: { query: unknown }) => {
          queries.categories = args.query
          return over.categories?.() ?? json({ categories: [{ id: "c1", name: "野菜" }] })
        },
      },
    },
  } as unknown as ApiClient
  return { client, queries, stockQueries }
}

test("loadStockRows asks for expired stocks too and shows the rows the API returns as is", async () => {
  // 数量 0 の在庫を除くのは API の既定 (includeEmpty なし)。偽の API にあえて数量 0 の行を返させ、
  // 端末側では絞り直さずにそのまま出すことを確かめる
  const { client, queries, stockQueries } = fakeListClient()
  const r = await loadStockRows(client, GROUP, new Date("2026-12-28T20:00:00Z"))
  expect(stockQueries).toEqual([
    { groupId: GROUP, includeExpired: "true" },
    {
      groupId: GROUP,
      expiringBefore: "2027-01-05",
      includeExpired: "true",
      includeEmpty: "true",
    },
  ])
  expect(queries.items).toEqual({ groupId: GROUP })
  expect(queries.locations).toEqual({ groupId: GROUP })
  expect(queries.categories).toEqual({ groupId: GROUP })
  expect(r.ok && r.rows.map((x) => x.id)).toEqual(["alive", "used-up", "expired"])
  expect(r.ok && r.rows[0]?.itemName).toBe("Tomato")
  expect(r.ok && r.rows[0]?.categoryId).toBe("c1")
  expect(r.ok && r.rows[0]?.categoryName).toBe("野菜")
})

test("loadStockRows joins the expiring response for the summary", async () => {
  const { client } = fakeListClient()
  const r = await loadStockRows(client, GROUP, new Date("2026-12-28T20:00:00Z"))

  expect(r.ok && r.expiringRows.map((x) => x.id)).toEqual(["today", "soon"])
  expect(r.ok && r.expiringRows[0]?.itemName).toBe("Tomato")
  expect(r.ok && r.expiringRows[0]?.locationName).toBe("Pantry")
})

test("loadStockRows reports which request failed", async () => {
  const { client } = fakeListClient({ stocks: () => new Response("x", { status: 500 }) })
  expect(await loadStockRows(client, GROUP)).toEqual({ ok: false, message: "stocks HTTP 500" })
  const items = fakeListClient({ items: () => new Response("x", { status: 502 }) })
  expect(await loadStockRows(items.client, GROUP)).toEqual({ ok: false, message: "items HTTP 502" })
  const locs = fakeListClient({ locations: () => new Response("x", { status: 503 }) })
  expect(await loadStockRows(locs.client, GROUP)).toEqual({
    ok: false,
    message: "locations HTTP 503",
  })
  const cats = fakeListClient({ categories: () => new Response("x", { status: 504 }) })
  expect(await loadStockRows(cats.client, GROUP)).toEqual({
    ok: false,
    message: "categories HTTP 504",
  })
})

test("loadStockRows reports the expiring stocks request separately", async () => {
  const { client } = fakeListClient({
    stocks: (query) =>
      query.expiringBefore
        ? new Response("x", { status: 500 })
        : json({ stocks: [stockDto("alive", 1)] }),
  })

  expect(await loadStockRows(client, GROUP)).toEqual({
    ok: false,
    message: "expiring stocks HTTP 500",
  })
})
