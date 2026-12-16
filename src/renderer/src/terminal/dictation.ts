// Zustand des Diktats (außerhalb von React, wie die Terminals). Main liefert die Ereignisse des nativen Helfers.
import { useSyncExternalStore } from 'react'
import { locale } from '@shared/i18n'
import type { DictationEvent } from '@shared/types'
import { insertDictation } from './registry'

export interface DictationState {
  tabId: string | null
  phase: 'idle' | 'starting' | 'listening' | 'stopping'
  /** Bisher erkannter Text (Zwischenstand). */
  text: string
  /** Fehlercode des Helfers (missing, mic-denied, speech-denied, killed …) und seine Meldung. */
  error: { code: string; text: string } | null
}

const IDLE: DictationState = { tabId: null, phase: 'idle', text: '', error: null }
let state: DictationState = IDLE
const listeners = new Set<() => void>()
let errorTimer = 0
let subscribed = false

function set(next: DictationState): void {
  state = next
  for (const l of listeners) l()
}

function onEvent(e: DictationEvent): void {
  if (e.tabId !== state.tabId && e.type !== 'error') return
  switch (e.type) {
    case 'ready':
      return set({ ...state, phase: state.phase === 'stopping' ? 'stopping' : 'listening' })
    case 'partial':
      return set({ ...state, text: e.text })
    case 'final':
      insertDictation(e.tabId, e.text)
      return set(IDLE)
    case 'cancelled':
      return set(IDLE)
    case 'error':
      window.clearTimeout(errorTimer)
      set({ ...IDLE, error: { code: e.code ?? 'error', text: e.text } })
      errorTimer = window.setTimeout(() => {
        if (state.error) set(IDLE)
      }, 8000)
  }
}

function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  window.stellwerk.onDictation(onEvent)
}

export const getDictation = (): DictationState => state

export function startDictation(tabId: string): void {
  ensureSubscribed()
  window.clearTimeout(errorTimer)
  set({ tabId, phase: 'starting', text: '', error: null })
  window.stellwerk.dictationStart(tabId, locale())
}

/** Aufnahme beenden – der Text landet danach in der Eingabezeile. */
export function finishDictation(): void {
  if (state.phase === 'idle') return
  set({ ...state, phase: 'stopping' })
  window.stellwerk.dictationStop()
}

export function cancelDictation(): void {
  if (state.phase === 'idle' && !state.error) return
  window.stellwerk.dictationCancel()
  set(IDLE)
}

/** ⌘⇧D bzw. Mikrofon-Knopf: starten oder (läuft schon) beenden. */
export function toggleDictation(tabId: string | null): void {
  if (state.phase !== 'idle') finishDictation()
  else if (tabId) startDictation(tabId)
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useDictation(): DictationState {
  return useSyncExternalStore(subscribe, getDictation)
}
