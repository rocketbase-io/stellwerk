import { readFile } from 'node:fs/promises'
import { run } from '../inspect/exec'
import { runProgram } from '../proc/program'

// Kennung des Rechners für den Sync. Ohne Electron, damit der Parser prüfbar ist.

/** `MachineGuid` aus der Ausgabe von `reg query … /v MachineGuid`. */
export function parseMachineGuid(output: string): string | null {
  return /^\s*MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{8,64})\s*$/m.exec(output)?.[1].toLowerCase() ?? null
}

/**
 * Kennung des Rechners: macOS aus ioreg, Linux aus `/etc/machine-id` (systemd, bei D-Bus als Ausweichdatei), Windows
 * die `MachineGuid` der Installation aus der Registry.
 */
export async function machineId(platform: string = process.platform): Promise<string | null> {
  if (platform === 'darwin') {
    const out = await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
    return /"IOPlatformUUID" = "([^"]+)"/.exec(out ?? '')?.[1] ?? null
  }
  if (platform === 'linux')
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      const id = (await readFile(file, 'utf8').catch(() => '')).trim()
      if (id) return id
    }
  if (platform === 'win32') {
    // `/reg:64`: ein 32-Bit-Prozess sähe sonst den umgeleiteten Zweig, in dem der Wert fehlt.
    const r = await runProgram(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'],
      { timeoutMs: 5000 },
    )
    return r.code === 0 ? parseMachineGuid(r.stdout) : null
  }
  return null
}
