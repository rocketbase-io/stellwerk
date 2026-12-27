import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isContainerName, isDistroName, sshConfigHosts } from '@shared/host'
import type { HostChoices } from '@shared/dialogs'

// Vorschläge für die Auswahl eines Hosts: was dieser Rechner schon kennt. Gefragt wird nur beim Öffnen der Auswahl.

function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  encoding: BufferEncoding,
): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 4000, env, windowsHide: true, encoding: 'buffer' }, (err, stdout) =>
      resolve(err ? '' : stdout.toString(encoding)),
    )
  })
}

/** Laufende Container aus `docker ps --format '{{.Names}}\t{{.Image}}'`. */
export function parseContainers(out: string): HostChoices['containers'] {
  return out
    .split('\n')
    .map((line) => line.trim().split('\t'))
    .filter(([name]) => isContainerName(name))
    .map(([name, image]) => ({ name, image: image ?? '' }))
}

/** Distributionen aus `wsl.exe -l -q` (UTF-16, mit Leerzeilen und NUL-Resten). */
export function parseDistros(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.replace(/\0/g, '').trim())
    .filter((l) => isDistroName(l) && !/^docker-desktop/.test(l))
}

export async function hostChoices(env: NodeJS.ProcessEnv): Promise<HostChoices> {
  const [config, containers, distros] = await Promise.all([
    readFile(join(homedir(), '.ssh', 'config'), 'utf8').catch(() => ''),
    run('docker', ['ps', '--format', '{{.Names}}\t{{.Image}}'], env, 'utf8'),
    process.platform === 'win32' ? run('wsl.exe', ['-l', '-q'], env, 'utf16le') : Promise.resolve(''),
  ])
  return { ssh: sshConfigHosts(config), containers: parseContainers(containers), wsl: parseDistros(distros) }
}
