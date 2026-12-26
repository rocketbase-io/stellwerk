import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

// Im Dateimanager kopierte Dateien unter Linux. Chromium reicht sie beim Einfügen nicht immer als Dateien durch; dann
// liest Main die Zwischenablage selbst. Nautilus und Nemo schreiben `x-special/gnome-copied-files` („copy“ oder „cut“,
// dann je Zeile eine Adresse), Dolphin, Thunar und andere `text/uri-list`.

export const COPIED_FORMATS = ['x-special/gnome-copied-files', 'text/uri-list']

/** Pfade aus einer solchen Liste; alles außer `file://`-Adressen fällt weg. */
export function parseCopiedFiles(text: string): string[] {
  const paths: string[] = []
  for (const line of text.split(/\r?\n|\0/)) {
    const uri = line.trim()
    if (!uri.startsWith('file://')) continue
    try {
      const path = fileURLToPath(uri, { windows: false })
      if (isAbsolute(path) && !paths.includes(path)) paths.push(path)
    } catch {
      // keine gültige Adresse
    }
  }
  return paths
}

/** Kopierte Dateien aus der Zwischenablage; `read` liefert den Inhalt eines Formats ('' = gibt es nicht). */
export async function copiedFiles(
  read: (format: string) => Promise<string>,
  platform: string = process.platform,
): Promise<string[]> {
  if (platform !== 'linux') return []
  for (const format of COPIED_FORMATS) {
    const paths = parseCopiedFiles(await read(format).catch(() => ''))
    if (paths.length) return paths
  }
  return []
}

/** Ein Format der Zwischenablage als Text; Electron nennt rohe Formate des Systems `electron application/osclipboard`. */
export async function clipboardText(
  items: readonly { getType(type: string): Promise<unknown> }[],
  format: string,
): Promise<string> {
  for (const type of [format, `electron application/osclipboard;format="${format}"`])
    for (const item of items) {
      try {
        const data = await item.getType(type)
        if (data instanceof Blob) return await data.text()
      } catch {
        // Format fehlt in diesem Eintrag
      }
    }
  return ''
}
