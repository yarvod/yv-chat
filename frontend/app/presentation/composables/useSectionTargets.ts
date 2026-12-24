import { computed } from 'vue'

export interface SectionTargets {
  userId: string | null
  chat: string
  rooms: string
}

export interface VisitedRoute {
  path: string
  fullPath: string
}

function emptyTargets(userId: string | null): SectionTargets {
  return { userId, chat: '/chat', rooms: '/rooms' }
}

/** The next targets after a visit; another account starts from empty sections. */
export function sectionTargetsAfter(
  targets: SectionTargets,
  userId: string | null,
  route: VisitedRoute,
): SectionTargets {
  const own = targets.userId === userId ? targets : emptyTargets(userId)
  if (route.path === '/chat') return { ...own, chat: route.fullPath }
  if (route.path === '/rooms') return { ...own, rooms: route.fullPath }
  return own
}

/**
 * Remembers what was open in each section, so its tab returns there. App-wide state,
 * not a layout ref: the call screen has its own layout and the tabs are rebuilt after it.
 */
export function useSectionTargets() {
  const state = useState<SectionTargets>('section-targets', () => emptyTargets(null))

  function remember(userId: string | null, route: VisitedRoute): void {
    state.value = sectionTargetsAfter(state.value, userId, route)
  }

  return {
    chat: computed(() => state.value.chat),
    rooms: computed(() => state.value.rooms),
    remember,
  }
}
