import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'de.com.yoowee.chat',
  appName: 'yv-chat',
  webDir: '.output/public',
  loggingBehavior: 'none',
  server: {
    hostname: 'app.yvchat.local',
  },
  plugins: {
    CapacitorCookies: { enabled: true },
    CapacitorHttp: { enabled: true },
    Keyboard: { resize: 'native' },
    // Foreground delivery is rendered by the active app/WebSocket just like the PWA.
    PushNotifications: { presentationOptions: [] },
    StatusBar: { overlaysWebView: true },
    // The page always has viewport-fit=cover; knowing it early avoids bars that jump away on load.
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
  ios: {
    preferredContentMode: 'mobile',
    webContentsDebuggingEnabled: false,
  },
  android: {
    webContentsDebuggingEnabled: false,
  },
}

export default config
