import { Bonjour, type Service } from 'bonjour-service'
import { cleanDeviceName, isDeviceId, isLocalAddress, REMOTE_PROTOCOL, REMOTE_SERVICE } from '@shared/remote'

// Geräte im lokalen Netz finden (Bonjour, `_stellwerk._tcp`). Was hier ankommt, ist nur ein Hinweis, wohin man sich
// verbinden kann: Name und Kennung kann im Netz jeder behaupten, geprüft wird erst beim Handshake.

export interface FoundDevice {
  id: string
  name: string
  port: number
  addresses: string[]
}

export interface Discovery {
  start(
    self: { id: string; name: string; port: number },
    events: { onFound(d: FoundDevice): void; onLost(id: string): void },
  ): void
  stop(): Promise<void>
}

/** IPv4 zuerst: link-local IPv6 braucht eine Zonenangabe, die der Eintrag nicht mitbringt. */
export function usableAddresses(list: readonly string[] | undefined): string[] {
  const ok = (list ?? []).filter((a) => isLocalAddress(a) && !/^fe[89ab]/i.test(a))
  return [...ok.filter((a) => !a.includes(':')), ...ok.filter((a) => a.includes(':'))]
}

export function toFound(s: Pick<Service, 'txt' | 'port' | 'addresses'>, ownId: string): FoundDevice | null {
  const txt = (s.txt ?? {}) as Record<string, unknown>
  if (!isDeviceId(txt.id) || txt.id === ownId || String(txt.v) !== String(REMOTE_PROTOCOL)) return null
  const addresses = usableAddresses(s.addresses)
  if (!addresses.length || !(s.port >= 1 && s.port <= 65535)) return null
  return { id: txt.id, name: cleanDeviceName(txt.name) || txt.id.slice(0, 8), port: s.port, addresses }
}

export function createDiscovery(): Discovery {
  let bonjour: Bonjour | null = null
  return {
    start(self, events) {
      const b = new Bonjour(undefined, () => undefined) // Fehler des Sockets (kein Netz) nicht werfen
      bonjour = b
      b.publish({
        name: `stellwerk-${self.id.slice(0, 12)}`,
        type: REMOTE_SERVICE,
        port: self.port,
        txt: { id: self.id, name: self.name, v: String(REMOTE_PROTOCOL) },
      }).on('error', () => undefined)
      const ids = new Map<string, string>() // Dienstname → Gerät
      const browser = b.find({ type: REMOTE_SERVICE })
      const up = (s: Service): void => {
        const d = toFound(s, self.id)
        if (!d) return
        ids.set(s.fqdn, d.id)
        events.onFound(d)
      }
      browser.on('up', up)
      browser.on('txt-update', up)
      browser.on('srv-update', up)
      browser.on('down', (s) => {
        const id = ids.get(s.fqdn)
        if (!id) return
        ids.delete(s.fqdn)
        events.onLost(id)
      })
    },
    stop: () =>
      new Promise((resolve) => {
        const b = bonjour
        bonjour = null
        if (!b) return resolve()
        // Abmelden, damit andere Geräte uns sofort als weg sehen; hängt das Netz, trotzdem enden.
        const t = setTimeout(done, 1500)
        function done(): void {
          clearTimeout(t)
          try {
            b!.destroy()
          } catch {
            // schon zu
          }
          resolve()
        }
        try {
          b.unpublishAll(done)
        } catch {
          done()
        }
      }),
  }
}
