// Was sich je Plattform an Fenster, Menü und Taskleiste unterscheidet – ohne Electron, damit es sich testen lässt.

/** `appId` aus `electron-builder.yml`; NSIS trägt sie in die Verknüpfung im Startmenü ein. */
export const APP_ID = 'io.rocketbase.stellwerk'

/**
 * Kennung für die Taskleiste von Windows. Sie muss zur Verknüpfung passen, sonst gruppiert Windows das Fenster nicht
 * mit dem angehefteten Symbol und Benachrichtigungen nennen die App nicht. Dev bekommt eine eigene: beide laufen
 * nebeneinander und sollen nicht unter einem Symbol liegen.
 */
export const appUserModelId = (isPackaged: boolean): string => (isPackaged ? APP_ID : `${APP_ID}.dev`)

/**
 * Menükürzel außerhalb von macOS, für die `Ctrl+Shift+<Buchstabe des Mac-Kürzels>` schon vergeben ist. Nie
 * `Ctrl+Alt+…`: das ist auf den meisten Tastaturen außerhalb der USA AltGr, das Menü spränge beim Tippen von € (AltGr+E)
 * oder ś (AltGr+S) an.
 */
export const OTHER_KEYS = {
  /** `Ctrl+Shift+P` ist die Befehlspalette; N wie „Go to File“ in IntelliJ. */
  quickOpen: 'Ctrl+Shift+N',
  saveAll: 'Ctrl+Shift+L',
  sendToClaude: 'Ctrl+Shift+M',
  /** `Ctrl+Shift+G` öffnet ein Projekt. */
  gitView: 'Ctrl+Shift+H',
  projectTimes: 'Ctrl+Shift+B',
  timeTracking: 'Ctrl+Shift+Y',
} as const

/** Die Alt-Taste allein, gedrückt oder losgelassen (`before-input-event`); AltGr heißt `AltGraph`. */
export const isBareAlt = (input: { key: string }): boolean => input.key === 'Alt'
