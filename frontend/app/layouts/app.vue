<script setup lang="ts">
import { computed, provide, ref, watch } from 'vue'

import DeviceReenrollmentForm from '../components/auth/DeviceReenrollmentForm.vue'
import RoomCallDock from '../components/calls/rooms/RoomCallDock.vue'
import ConversationAudioPlayer from '../components/chat/ConversationAudioPlayer.vue'
import AppIcon from '../components/ui/AppIcon.vue'
import BrandMark from '../components/ui/BrandMark.vue'
import ConnectionStatus from '../components/ui/ConnectionStatus.vue'
import DeviceHistorySyncBanner from '../components/ui/DeviceHistorySyncBanner.vue'
import InstallAppPrompt from '../components/ui/InstallAppPrompt.vue'
import PushPermissionPrompt from '../components/ui/PushPermissionPrompt.vue'
import { selectedConversationId } from '../presentation/chat/conversation-route'
import type { AppIconName } from '../presentation/icons'
import { useAuth } from '../presentation/composables/useAuth'
import {
  deviceCryptoIssueMessage,
  deviceCryptoIssueNeedsReconnect,
  useDeviceCryptoLifecycle,
} from '../presentation/composables/useDeviceCryptoLifecycle'
import { useAppInstall } from '../presentation/composables/useAppInstall'
import { usePreferences } from '../presentation/composables/usePreferences'
import { useSectionTargets } from '../presentation/composables/useSectionTargets'
import {
  conversationAudioPlayerKey,
  createConversationAudioPlayerController,
} from '../presentation/composables/useConversationAudioPlayer'

const auth = useAuth()
const install = useAppInstall()
const { $frontend } = useNuxtApp()
const audioPlayer = createConversationAudioPlayerController()
const audioSource = audioPlayer.source
const audioRequest = audioPlayer.request
provide(conversationAudioPlayerKey, audioPlayer)
const deviceCrypto = useDeviceCryptoLifecycle(auth.user)
const reenrollmentVisible = ref(false)
const reenrollmentBusy = ref(false)
const reenrollmentMessage = ref<string | null>(null)
usePreferences()
const route = useRoute()
const sectionTargets = useSectionTargets()
interface NavigationItem {
  to: string
  label: string
  icon: AppIconName
}
const items = computed<NavigationItem[]>(() => [
  { to: sectionTargets.chat.value, label: 'Чаты', icon: 'chat' },
  { to: sectionTargets.rooms.value, label: 'Комнаты', icon: 'phone' },
  { to: '/settings', label: 'Настройки', icon: 'settings' },
  ...(auth.user.value?.isAdmin ? [{ to: '/admin/users', label: 'Люди', icon: 'users' as const }] : []),
])
const conversationFocused = computed(() => (
  route.path === '/chat' && selectedConversationId(route.query.conversation) !== null
))

/** Settings offer the same as cards; other pages have no sidebar to float over. */
const promptsVisible = computed(() => route.path === '/chat' || route.path === '/rooms')

function isNavigationItemActive(to: string): boolean {
  return route.path.startsWith(to.split('?')[0] ?? to)
}

watch(
  [() => route.fullPath, () => auth.user.value?.userId ?? null] as const,
  ([fullPath, userId]) => sectionTargets.remember(userId, { path: route.path, fullPath }),
  { immediate: true },
)

function performMobileTabSelection(to: string): void {
  if (isNavigationItemActive(to)) return
  $frontend.haptics.perform('selection')
}

function openReenrollment(): void {
  reenrollmentMessage.value = null
  reenrollmentVisible.value = true
}

function closeReenrollment(): void {
  if (reenrollmentBusy.value) return
  reenrollmentMessage.value = null
  reenrollmentVisible.value = false
}

async function enrollReplacementDevice(password: string): Promise<void> {
  if (reenrollmentBusy.value) return
  reenrollmentBusy.value = true
  reenrollmentMessage.value = null
  try {
    if (!await auth.enrollReplacementDevice(password)) {
      reenrollmentMessage.value = 'Сессия изменилась. Обновите приложение и повторите попытку.'
      return
    }
    reenrollmentVisible.value = false
  } catch {
    reenrollmentMessage.value = 'Пароль не подошёл или сервер недоступен. Текущая сессия сохранена.'
  } finally {
    reenrollmentBusy.value = false
  }
}
</script>

<template>
  <main class="product-shell" :class="{ 'product-shell--conversation': conversationFocused }">
    <ConnectionStatus />
    <DeviceHistorySyncBanner />
    <!-- One suggestion at a time; on iOS notifications need the installed app anyway. -->
    <template v-if="promptsVisible">
      <InstallAppPrompt v-if="install.suggested.value" />
      <PushPermissionPrompt v-else />
    </template>
    <section
      v-if="deviceCrypto.state.status === 'unavailable'"
      class="device-crypto-warning"
      role="alert"
    >
      <p>
        {{ deviceCryptoIssueMessage(deviceCrypto.state.issue) }}
        Защищённые функции отключены.
      </p>
      <DeviceReenrollmentForm
        v-if="deviceCryptoIssueNeedsReconnect(deviceCrypto.state.issue) && reenrollmentVisible"
        :busy="reenrollmentBusy"
        :message="reenrollmentMessage"
        @submit="enrollReplacementDevice"
        @cancel="closeReenrollment"
      />
      <button
        v-else-if="deviceCryptoIssueNeedsReconnect(deviceCrypto.state.issue)"
        class="button button--primary button--compact"
        type="button"
        @click="openReenrollment"
      >
        Подключить эту PWA
      </button>
      <button v-else class="button button--secondary button--compact" type="button" @click="deviceCrypto.retry">Повторить</button>
    </section>
    <aside class="app-rail">
      <NuxtLink class="rail-brand" to="/chat" aria-label="Открыть чаты">
        <BrandMark size="rail" />
      </NuxtLink>
      <nav class="rail-nav" aria-label="Основная навигация">
        <NuxtLink
          v-for="item in items"
          :key="item.label"
          :to="item.to"
          class="rail-link"
          :class="{ active: isNavigationItemActive(item.to) }"
        >
          <AppIcon :name="item.icon" /><small>{{ item.label }}</small>
        </NuxtLink>
      </nav>
    </aside>
    <section class="product-content">
      <RoomCallDock />
      <ConversationAudioPlayer
        v-if="audioSource"
        :key="audioSource.conversationId"
        :conversation-id="audioSource.conversationId"
        :conversation-title="audioSource.conversationTitle"
        :tracks="audioSource.tracks"
        :request="audioRequest"
        :load-attachment="audioSource.loadAttachment"
        :media-session="$frontend.audioMediaSession"
        @close="audioPlayer.close"
        @playback-change="audioPlayer.reportPlayback"
      />
      <div class="product-route-content"><slot /></div>
    </section>
    <nav class="mobile-tabs" aria-label="Основная навигация">
      <NuxtLink
        v-for="item in items"
        :key="item.label"
        :to="item.to"
        class="mobile-tab"
        :class="{ active: isNavigationItemActive(item.to) }"
        @click="performMobileTabSelection(item.to)"
      >
        <AppIcon :name="item.icon" /><small>{{ item.label }}</small>
      </NuxtLink>
    </nav>
  </main>
</template>
