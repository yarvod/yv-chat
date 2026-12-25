import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import { StatusBar, Style } from '@capacitor/status-bar'

import type { ResolvedTheme } from '../../domain/preferences/theme'
import { SYSTEM_BAR_COLORS } from '../browser/theme-preferences'

interface AppSurfacePlugin {
  setColor(options: { color: string }): Promise<void>
  ready(): Promise<void>
}

const appSurface = registerPlugin<AppSurfacePlugin>('AppSurface')

export class CapacitorSystemUi {
  async applyTheme(theme: ResolvedTheme): Promise<void> {
    if (Capacitor.getPlatform() !== 'android') {
      await StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light })
      return
    }
    // Both bars at once: the navigation bar otherwise keeps following the phone's theme.
    // SystemBars also repaints the window, so our color goes second.
    await SystemBars.setStyle({ style: theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light })
    await appSurface.setColor({ color: SYSTEM_BAR_COLORS[theme] })
  }

  /** The first screen is painted: the Android splash may go. */
  async markReady(): Promise<void> {
    if (Capacitor.getPlatform() === 'android') await appSurface.ready()
  }

  async subscribeKeyboard(root: HTMLElement): Promise<() => void> {
    const showing = await Keyboard.addListener('keyboardWillShow', () => {
      root.classList.add('app-keyboard-active')
    })
    const hiding = await Keyboard.addListener('keyboardWillHide', () => {
      root.classList.remove('app-keyboard-active')
    })
    return () => {
      void showing.remove()
      void hiding.remove()
      root.classList.remove('app-keyboard-active')
    }
  }
}
