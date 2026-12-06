import { useCallback, useEffect, useRef, useState } from "react"
import { getApiClient } from "./api"
import { useCurrentGroup } from "./current-group"
import { loadStockRows, type StockListItem } from "./stock-join"

export type { StockListItem }

// 在庫一覧 + アイテム / 場所マスタを並行取得して、画面表示用に join したデータを返す。
// react-query は依存追加を増やすので useState/useEffect の最小構成で。
// 規模が増えたら別途 issue で react-query 導入を検討。

type State =
  | { status: "loading" }
  | { status: "ok"; rows: StockListItem[]; expiringRows: StockListItem[] }
  | { status: "error"; message: string }

export function useStocks(): { state: State; reload: () => void } {
  const [state, setState] = useState<State>({ status: "loading" })
  const [reloadKey, setReloadKey] = useState(0)
  const reload = useCallback(() => setReloadKey((n) => n + 1), [])
  const groupId = useCurrentGroup().group?.id
  const loadedGroupId = useRef(groupId)

  useEffect(() => {
    if (!groupId) return
    // 前のグループの行を見せたままにしない。同じグループの reload では spinner を出さない
    if (loadedGroupId.current !== groupId) {
      loadedGroupId.current = groupId
      setState({ status: "loading" })
    }
    let cancelled = false
    void (async () => {
      try {
        const r = await loadStockRows(getApiClient(), groupId)
        // 本文を読む間にグループが変わっていたら、前のグループの行で上書きしない
        if (cancelled) return
        setState(
          r.ok
            ? { status: "ok", rows: r.rows, expiringRows: r.expiringRows }
            : { status: "error", message: r.message },
        )
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : "unknown"
        setState({ status: "error", message })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadKey, groupId])

  return { state, reload }
}
