// Einstellungen aus der Zeit, als die App „pitstop“ hieß (`pitstop.*` → `stellwerk.*`).
// Der Local Storage liegt in den App-Daten, die Main beim ersten Start mit übernimmt.
const OLD = 'pitstop.'
const NEW = 'stellwerk.'

try {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
  for (const key of keys) {
    if (!key?.startsWith(OLD)) continue
    const value = localStorage.getItem(key)
    const target = NEW + key.slice(OLD.length)
    if (value !== null && localStorage.getItem(target) === null) localStorage.setItem(target, value)
    localStorage.removeItem(key)
  }
} catch {
  // Ohne Local Storage gibt es nichts zu übernehmen.
}

export {}
