import type { PitstopApi } from '../shared/types'

declare global {
  interface Window {
    pitstop: PitstopApi
  }
}
