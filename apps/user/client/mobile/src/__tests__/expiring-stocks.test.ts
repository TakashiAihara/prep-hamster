import { expect, test } from "bun:test"
import {
  addDaysToIsoDate,
  expiryDeadline,
  expiryWindow,
  isExpiringStockRow,
  sortExpiringStockRows,
  todayInJst,
} from "../expiring-stocks"

test("todayInJst uses the JST calendar date around the UTC boundary", () => {
  expect(todayInJst(new Date("2026-12-06T14:59:59Z"))).toBe("2026-12-06")
  expect(todayInJst(new Date("2026-12-06T15:00:00Z"))).toBe("2026-12-07")
})

test("expiryWindow spans seven days after the JST today, across a year boundary", () => {
  expect(expiryWindow(new Date("2026-12-28T20:00:00Z"))).toEqual({
    today: "2026-12-29",
    before: "2027-01-05",
  })
})

test("addDaysToIsoDate keeps the date-only value across a month boundary", () => {
  expect(addDaysToIsoDate("2026-02-26", 7)).toBe("2026-03-05")
})

test("expiryDeadline picks the earlier non-null date like the notification job", () => {
  expect(expiryDeadline({ useByDate: null, bestBeforeDate: null })).toBeNull()
  expect(expiryDeadline({ useByDate: "2026-12-08", bestBeforeDate: null })).toBe("2026-12-08")
  expect(expiryDeadline({ useByDate: null, bestBeforeDate: "2026-12-09" })).toBe("2026-12-09")
  expect(expiryDeadline({ useByDate: "2026-12-10", bestBeforeDate: "2026-12-09" })).toBe(
    "2026-12-09",
  )
})

const expiringRow = (date: string) => ({ quantity: 1, useByDate: date, bestBeforeDate: null })

test("isExpiringStockRow includes today and the window end but excludes expired or later rows", () => {
  expect(isExpiringStockRow(expiringRow("2026-12-29"), "2026-12-29", "2027-01-05")).toBe(true)
  expect(isExpiringStockRow(expiringRow("2027-01-05"), "2026-12-29", "2027-01-05")).toBe(true)
  expect(isExpiringStockRow(expiringRow("2026-12-28"), "2026-12-29", "2027-01-05")).toBe(false)
  expect(isExpiringStockRow(expiringRow("2027-01-06"), "2026-12-29", "2027-01-05")).toBe(false)
})

test("isExpiringStockRow requires a positive quantity and a deadline", () => {
  const base = { useByDate: "2026-12-30", bestBeforeDate: null }
  expect(isExpiringStockRow({ ...base, quantity: 0 }, "2026-12-29", "2027-01-05")).toBe(false)
  expect(isExpiringStockRow({ ...base, quantity: 0.000001 }, "2026-12-29", "2027-01-05")).toBe(true)
  expect(
    isExpiringStockRow(
      { quantity: 1, useByDate: null, bestBeforeDate: null },
      "2026-12-29",
      "2027-01-05",
    ),
  ).toBe(false)
})

test("sortExpiringStockRows orders by the earliest deadline without mutating the input", () => {
  const rows = [
    { id: "late", useByDate: "2026-12-10", bestBeforeDate: null },
    { id: "mixed", useByDate: "2026-12-12", bestBeforeDate: "2026-12-08" },
    { id: "early", useByDate: null, bestBeforeDate: "2026-12-07" },
  ]

  expect(sortExpiringStockRows(rows).map((r) => r.id)).toEqual(["early", "mixed", "late"])
  expect(rows.map((r) => r.id)).toEqual(["late", "mixed", "early"])
})
