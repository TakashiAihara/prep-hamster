import { Stack } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { AuthStatusProvider } from "@/auth-status"
import { CurrentGroupProvider } from "@/current-group"
import { PushNotifications } from "@/push-notifications"

// サインインの有無での出し分けは各グループの layout (タブ / サインイン画面) が持つ。
// ここは navigator を常に描く (描かないうちに遷移すると expo-router が落ちる)。
export default function RootLayout() {
  return (
    <AuthStatusProvider>
      <CurrentGroupProvider>
        <StatusBar style="auto" />
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="sign-in" />
          <Stack.Screen name="stocks/[id]" options={{ headerShown: true, title: "在庫詳細" }} />
          <Stack.Screen
            name="groups"
            options={{ presentation: "modal", headerShown: true, title: "グループ" }}
          />
          <Stack.Screen
            name="locations"
            options={{ presentation: "modal", headerShown: true, title: "保管場所" }}
          />
          <Stack.Screen
            name="tags"
            options={{ presentation: "modal", headerShown: true, title: "タグ" }}
          />
        </Stack>
        <PushNotifications />
      </CurrentGroupProvider>
    </AuthStatusProvider>
  )
}
