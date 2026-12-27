import type { StellwerkApi } from '../shared/types'
import type { StellwerkEnv } from '../shared/names'

declare global {
  interface Window {
    stellwerk: StellwerkApi
    /** Fehlt in Fenstern ohne den Preload (Tests). */
    stellwerkEnv?: StellwerkEnv
  }
}
