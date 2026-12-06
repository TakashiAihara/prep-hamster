import { router } from "expo-router"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { EXPIRING_SOON_DAYS, expiryDeadline } from "./expiring-stocks"
import { formatQuantity } from "./stock-detail"
import type { StockListItem } from "./stock-join"

const SUMMARY_ROW_LIMIT = 3

function openStock(id: string) {
  router.push({ pathname: "/stocks/[id]", params: { id } })
}

// 在庫一覧の上部に出す期限サマリ。一覧の絞り込みには乗らず、通知と同じ対象を別に出す。
export function ExpiringStockSummary({ rows }: { rows: StockListItem[] }) {
  const first = rows[0]
  const shown = rows.slice(0, SUMMARY_ROW_LIMIT)

  return (
    <View style={styles.card} testID="expiring-summary">
      {first ? (
        <Pressable
          testID="expiring-summary-open-first"
          accessibilityRole="button"
          accessibilityLabel={`期限が近い在庫の先頭 ${first.itemName} を開く`}
          style={styles.header}
          onPress={() => openStock(first.id)}
        >
          <Text style={styles.title}>期限が近い在庫 ({EXPIRING_SOON_DAYS}日以内)</Text>
          <Text style={styles.count}>{rows.length}件</Text>
        </Pressable>
      ) : (
        <View style={styles.header} testID="expiring-summary-empty">
          <Text style={styles.title}>期限が近い在庫 ({EXPIRING_SOON_DAYS}日以内)</Text>
          <Text style={styles.empty}>対象の在庫はありません</Text>
        </View>
      )}
      {shown.map((row) => (
        <Pressable
          key={row.id}
          testID={`expiring-summary-row-${row.id}`}
          accessibilityRole="button"
          accessibilityLabel={`期限が近い在庫 ${row.itemName} を開く`}
          style={styles.row}
          onPress={() => openStock(row.id)}
        >
          <Text style={styles.itemName}>{row.itemName}</Text>
          <Text style={styles.meta}>
            {row.locationName} ・ {formatQuantity(row.quantity)} {row.unit} ・ 期限{" "}
            {expiryDeadline(row)}
          </Text>
        </Pressable>
      ))}
      {rows.length > shown.length ? (
        <Text style={styles.more}>ほか {rows.length - shown.length} 件</Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginTop: 8,
    borderWidth: 1,
    borderColor: "#f0c36d",
    borderRadius: 8,
    backgroundColor: "#fff8e6",
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  title: { fontSize: 13, fontWeight: "600", color: "#6b4e00" },
  count: { fontSize: 13, fontWeight: "700", color: "#6b4e00" },
  empty: { fontSize: 12, color: "#6b4e00" },
  row: { gap: 2, paddingVertical: 4 },
  itemName: { fontSize: 14, fontWeight: "600" },
  meta: { fontSize: 12, color: "#555" },
  more: { fontSize: 12, color: "#6b4e00" },
})
