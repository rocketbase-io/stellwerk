import type { StellwerkApi } from '../shared/types'

declare global {
  interface Window {
    stellwerk: StellwerkApi
  }
}
