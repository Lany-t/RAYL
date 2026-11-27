import { useEffect, useRef, useState } from 'react'
import { catalogIdSchema, sessionSchema } from '@rayl/shared'
import type { Session } from '@rayl/shared'
import { HttpError, requestJson } from './api'

type TelegramLayoutEvent = 'activated' | 'viewportChanged' | 'themeChanged' | 'fullscreenChanged' | 'fullscreenFailed' | 'homeScreenAdded'
type TelegramLayoutHandler = (details?: { isStateStable: boolean }) => void
type HomeScreenStatus = 'unsupported' | 'unknown' | 'added' | 'missed'

type TelegramWebApp = {
  initData: string
  platform: string
  isVersionAtLeast: (version: string) => boolean
  ready: () => void
  expand: () => void
  colorScheme?: 'light' | 'dark'
  isFullscreen?: boolean
  requestFullscreen?: () => void
  exitFullscreen?: () => void
  addToHomeScreen?: () => void
  checkHomeScreenStatus?: (callback: (status: HomeScreenStatus) => void) => void
  HapticFeedback?: { selectionChanged: () => void }
  viewportStableHeight?: number
  onEvent?: (event: TelegramLayoutEvent, handler: TelegramLayoutHandler) => void
  offEvent?: (event: TelegramLayoutEvent, handler: TelegramLayoutHandler) => void
  openLink?: (url: string) => void
  openTelegramLink?: (url: string) => void
  requestWriteAccess?: (callback: (allowed: boolean) => void) => void
  BackButton?: {
    show: () => void
    hide: () => void
    onClick: (handler: () => void) => void
    offClick: (handler: () => void) => void
  }
}

const webApp = (window as Window & { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp
const telegram = webApp && (webApp.initData || webApp.platform !== 'unknown') ? webApp : undefined
const backButton = telegram?.isVersionAtLeast('6.1') ? telegram.BackButton : undefined
let sessionRequest: Promise<Session> | undefined

async function exchangeSession(initData: string) {
  const request: RequestInit = {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData }),
  }
  try {
    return await requestJson('/api/auth/telegram', sessionSchema, request)
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) throw error
    await new Promise((resolve) => window.setTimeout(resolve, 750))
    return requestJson('/api/auth/telegram', sessionSchema, request)
  }
}

export function loadSession() {
  const initData = telegram?.initData
  sessionRequest ??= (initData
    ? exchangeSession(initData)
    : requestJson('/api/auth/session', sessionSchema)).finally(() => { sessionRequest = undefined })
  return sessionRequest
}

export function prepareTelegram() {
  if (!telegram) return
  document.documentElement.dataset.telegram = ''
  if (telegram.colorScheme) document.documentElement.dataset.telegramTheme = telegram.colorScheme
  backButton?.hide()
}

export function telegramStartPath() {
  const value = new URLSearchParams(telegram?.initData).get('start_param')
  const match = /^(item|application)_([a-f\d-]+)$/i.exec(value ?? '')
  if (!match) return null
  const id = catalogIdSchema.safeParse({ id: match[2] }).data?.id
  return id ? (match[1].toLowerCase() === 'item' ? '/items/' : '/applications/') + id.toLowerCase() : null
}

export function openInTelegram(url: string) {
  if (!telegram?.isVersionAtLeast('6.1')) return false
  if (new URL(url).hostname === 't.me') {
    if (!telegram.openTelegramLink) return false
    telegram.openTelegramLink(url)
  } else {
    if (!telegram.openLink) return false
    telegram.openLink(url)
  }
  return true
}

export function useTelegramReady() {
  const initialized = useRef(false)

  useEffect(() => {
    if (!telegram) return
    const app = telegram
    const root = document.documentElement
    let heightAtActivation: number | undefined

    const activate = () => {
      // Telegram can activate the WebView before replacing the minimized height.
      heightAtActivation = app.viewportStableHeight
      root.dataset.telegramResuming = ''
    }
    const viewportChanged: TelegramLayoutHandler = (details) => {
      if (details?.isStateStable && (heightAtActivation === undefined || app.viewportStableHeight !== heightAtActivation)) {
        delete root.dataset.telegramResuming
      }
    }
    const updateTheme = () => {
      if (app.colorScheme) root.dataset.telegramTheme = app.colorScheme
    }

    app.onEvent?.('activated', activate)
    app.onEvent?.('viewportChanged', viewportChanged)
    app.onEvent?.('themeChanged', updateTheme)
    if (!initialized.current) {
      initialized.current = true
      app.ready()
      app.expand()
    }

    return () => {
      app.offEvent?.('activated', activate)
      app.offEvent?.('viewportChanged', viewportChanged)
      app.offEvent?.('themeChanged', updateTheme)
      delete root.dataset.telegramResuming
    }
  }, [])
}

export function telegramSelectionChanged() {
  if (telegram?.isVersionAtLeast('6.1')) telegram.HapticFeedback?.selectionChanged()
}

export function canRequestTelegramWriteAccess() {
  return Boolean(telegram?.isVersionAtLeast('6.9') && telegram.requestWriteAccess)
}

export function requestTelegramWriteAccess() {
  return new Promise<boolean>((resolve, reject) => {
    if (!canRequestTelegramWriteAccess() || !telegram?.requestWriteAccess) {
      resolve(false)
      return
    }
    const timeout = window.setTimeout(() => reject(new Error('Telegram request timed out')), 60_000)
    try {
      telegram.requestWriteAccess((allowed) => {
        window.clearTimeout(timeout)
        resolve(allowed)
      })
    } catch (error) {
      window.clearTimeout(timeout)
      reject(error)
    }
  })
}

export function useTelegramDisplayControls() {
  const app = telegram?.isVersionAtLeast('8.0') ? telegram : undefined
  const [fullscreen, setFullscreen] = useState(app?.isFullscreen ?? false)
  const [homeScreen, setHomeScreen] = useState<HomeScreenStatus>()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!app) return
    let active = true
    const change = () => setFullscreen(!!app.isFullscreen)
    const failure = () => setFailed(true)
    const added = () => setHomeScreen('added')
    app.checkHomeScreenStatus?.((status) => { if (active) setHomeScreen(status) })
    app.onEvent?.('fullscreenChanged', change)
    app.onEvent?.('fullscreenFailed', failure)
    app.onEvent?.('homeScreenAdded', added)
    return () => {
      active = false
      app.offEvent?.('fullscreenChanged', change)
      app.offEvent?.('fullscreenFailed', failure)
      app.offEvent?.('homeScreenAdded', added)
    }
  }, [app])

  return {
    fullscreen, failed,
    toggleFullscreen: app?.requestFullscreen && app.exitFullscreen ? () => {
      setFailed(false)
      if (app.isFullscreen) app.exitFullscreen?.()
      else app.requestFullscreen?.()
    } : undefined,
    addShortcut: app?.addToHomeScreen && (homeScreen === 'missed' || homeScreen === 'unknown')
      ? () => app.addToHomeScreen?.() : undefined,
  }
}

export function useTelegramBackButton(onBack: () => void) {
  useEffect(() => {
    if (!backButton) return
    backButton.onClick(onBack)
    backButton.show()

    return () => {
      backButton.offClick(onBack)
      backButton.hide()
    }
  }, [onBack])
}
