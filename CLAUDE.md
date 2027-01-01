# stellwerk

Electron-Terminal mit vertikalen Tabs, spezialisiert auf Claude Code. Plan und Hintergrund: `PLAN.md`.

## Befehle

- `pnpm dev` – App starten (Hot Reload), `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`
- `pnpm install:app` – baut und ersetzt `/Applications/stellwerk.app` (`scripts/install-app.mjs`; läuft die App, tauscht
  ein abgekoppelter Prozess erst nach dem Beenden). `pnpm dev:sync` – Dev mit dem Stand der installierten App
- `pnpm build:agent` – Agent für Projekte auf anderen Rechnern nach `out/agent/` (Teil von `pnpm dev` und `pnpm build`)
- `pnpm build` – `.app` nach `dist/mac-arm64/` (Ziel arm64 ist fest im Script: die CI baut auf einem Intel-Runner)
- `pnpm build:linux`, `pnpm build:win` – AppImage/deb bzw. NSIS-Installer, jeweils auf dem eigenen System
- Nach `pnpm install` läuft `postinstall`: electron-rebuild + `scripts/fix-node-pty.cjs` (chmod für spawn-helper,
  sonst „posix_spawnp failed“)

## Aufbau

- `src/main/` – Hauptprozess. `TabManager.ts` ist der Kern (Tabs, Persistenz, Poll alle 1,5 s für
  Prozessbaum/cwd/git/Claude, Statuswechsel → Benachrichtigungen). `pty/` node-pty, `inspect/` ps/lsof/git,
  `claude/` **einziger** Ort, der Claudes interne Dateien liest, `notify/` Toast-Fenster, `store.ts` JSON in userData.
- `src/preload/` – typisierte IPC-Brücke, `src/shared/types.ts` – alle Typen und IPC-Kanäle.
- `src/renderer/` – React. xterm-Instanzen leben in `terminal/registry.ts` außerhalb von React
  (Tabs werden versteckt, nicht zerstört). `toast.html` + `src/toast/` = eigenes Fenster für Benachrichtigungen.
- Untergruppen (`TabGroup.sections`, `TabState.sectionId`): nur vom Nutzer angelegt (Gruppen-Kontextmenü), Tabs per
  Ziehen/Kontextmenü hinein. `TabManager.order()` sortiert Gruppe → Tabs ohne Untergruppe → Untergruppen und löst
  verwaiste `sectionId` – Indizes (Kürzel, `moveTab`) gelten über alle Ebenen.
- Projekt-Erkennung (gegen Tippen im Terminal eines anderen Projekts): `TabGroup.color` (16 Farben ohne Signal-
  und Akzentfarben, Mindestabstand im Test, `shared/project.ts` ist einzige Quelle, CSS daraus per `projectColorCss()` → `[data-pc]` mit
  `--project`/`--project-rgb`; beim Anlegen die am wenigsten benutzte Farbe) und Symbol: Logo aus dem Projekt
  (`main/projectLogo.ts`: selbst gewählte Datei `TabGroup.logo`, sonst feste Kandidaten, nie rekursiv, data-URL) →
  `emoji` → `initials`/aus dem Namen (`project/mark.tsx`). Zu sehen in Seitenleiste, Leiste unter dem Terminal (direkt unter der Eingabe, bewusst kein Rahmen) (`TerminalFooter.tsx`, dort
  auch der Diktat-Knopf), Toasts, als Schild beim Wechsel in ein anderes Projekt (`ProjectFlash.tsx`) und
  auf Wunsch als Wasserzeichen im Terminal (Projekt-Einstellungen, `TabGroup.watermark`, `terminal/Watermark.tsx`).
- Projektzeile je Gruppe in der Seitenleiste (`project/ProjectBar.tsx`, über den Startprofilen): Zeiten, Report (⌘⇧E = zuletzt offene),
  Projekt-Ansichten der Plugins, Einstellungen (Name, Beschreibung, Farbe, Symbol → `updateGroup`). Reiter in der
  Kopfzeile sind nur, was zum Tab gehört: Terminal, Editor, Git. Alles andere (Projekt, Plugin, Startprofil,
  Zeiterfassung, Plugin-Verwaltung) ist ein `Overlay` in `App.tsx`: höchstens eins, gilt auch für andere Projekte als das
  des aktiven Tabs, markiert ist dann sein Eintrag statt des Tabs, und Kopf-, Pin- und Statusleiste zeigen nichts vom Tab.
  Auswahl, Reihenfolge, Anordnung (eigene Zeile, hinter dem Namen, nur Menü) und Zähler der Tabs gelten für alle Projekte
  (Store `projectBar`, `shared/projectBar.ts`; Dialog „Symbole anpassen“ `dialogs/ProjectBarDialog.tsx`, Rechtsklick, Ziehen). Die Symbole brechen nie um,
  der Rest steht hinter „⋯“ (`fitCount`). Schließen: Klick auf den Tab (auch den aktiven), auf das Symbol, × oder ⌘W → was der Tab davor zeigte; ein Tab-Wechsel
  schließt es endgültig. Klick auf eine Benachrichtigung zeigt immer das Terminal (`show-terminal`). Einträge unten in
  der Seitenleiste sind per Rechtsklick ausblendbar (`hiddenEntries`), zurück über die Plugin-Verwaltung.
- Editor-Sicht je Gruppe (`⌘E`, Umschalter in `ContentHeader.tsx`): Main `src/main/files/` ist der **einzige**
  Dateizugriff dafür – jeder Pfad läuft durch `resolveInside()` (bleibt im Gruppenordner, auch über Symlinks);
  Watcher, Suche (`rg`, sonst `git grep`), Builder (`files/builders.ts`: npm & Co., Maven, Gradle, Make, just, Cargo, Go,
  Composer bis zwei Ebenen tief; `runTask` startet einen Tab der Gruppe, Befehle baut nur Main). Renderer
  `editor/`: Zustand + Monaco-Modelle in `state.ts` außerhalb von React, eine `EditorView` je geöffneter Gruppe
  (versteckt, nicht zerstört). Eigene Editor-Styles in `editor/editor.css`, Einstellungen in `editor/settings.ts`
  (localStorage), Dateien aus dem Finder (Ziehen oder ⌘V auf den Baum) kopiert `files/import.ts`: überschreibt nie ohne
  Rückfrage, Ersetztes geht in den Papierkorb. Unter Linux liest Main im Dateimanager kopierte Dateien selbst aus der
  Zwischenablage (`files/copied.ts`), wenn das Einfügen sie nicht mitbringt. Bilder zeigt `ImageView.tsx` (`filesImage`,
  data-URL bis 30 MB; SVG bleibt Text; Zoom in Stufen aus `shared/zoom.ts`), PDF zeigt `PdfView.tsx` mit pdf.js
  (`filesPdf`, bis 200 MB; `pdf.ts` zeichnet Seiten nur in Sichtweite, `pdfLib.ts` ist ein eigener Chunk; Schriften,
  Zeichentabellen und Bilddecoder liegen als Dateien unter `pdfjs/` neben der Seite, `scripts/pdf-assets.mjs`). Eine PDF
  gilt beim Lesen immer als Binärdatei. Suche in der PDF (⌘F): Treffer rechnet `shared/pdftext.ts` über den Text aller
  Seiten, markiert wird in den Textstücken über der Seite. Vergleich zweier Stände (`PdfDiff`, im Editor gegen HEAD, in der
  Git-Sicht über `GitDiff.pdfs`, je Stand bis 50 MB) blättert gemeinsam. Vorschau-Arten in `EditorPane.tsx`
  (`previewKind`): Markdown, SVG, CSV/TSV als Tabelle (`CsvView.tsx`, Parser `shared/csv.ts`, nur sichtbare Zeilen) und
  HTML (`HtmlView.tsx`): ein iframe unter `stellwerk-preview://<gruppe>/<pfad>` (`main/files/preview.ts`,
  `shared/preview.ts`), der nur Dateien des Projekts lädt. Der CSP-Kopf sperrt das Netz, damit eine HTML-Datei aus einem
  fremden Repo nichts aus dem Projekt hinausträgt; Links nach außen tun deshalb nichts (`guardLinks`). Nie
  `allow-popups` oder ein Öffnen im Browser auf Wunsch der Seite ergänzen. Electron nimmt eigene Schemata nur in einem
  Aufruf an (`registerPluginScheme([…])`). Reine
  Helfer (testbar) in `shared/textdiff.ts`, `editor/replaceText.ts`, `terminal/fileLinks.ts`.
- Kontextmenüs zeichnet die App selbst (`renderer/menu/`, Typen und `tidyMenu` in `shared/menu.ts`): Renderer
  `showMenu(items)`, Main `openMenu()` (Einträge mit `click`, läuft über `dialogs.menu`, Systemmenü nur als Rückfall).
  Aufbau wie IntelliJ: Häufiges oben, Themen als Untermenü, Symbole nur zur Orientierung (`menu/icons.tsx`), Löschen
  `danger`. Der Editor hat Monacos Menü aus (`contextmenu: false`) und baut seins in `editor/editorMenu.ts`. Monaco ist
  deutsch, weil `main.tsx` vor allem anderen `monaco-editor/nls/lang/de.js` lädt.
- Dialoge: Rückfragen und Ordnerauswahl zeigt die App selbst (`main/dialogs.ts` → `renderer/dialogs/`, Typen
  `shared/dialogs.ts`), nie `dialog.show…` direkt. Main: `dialogs.ask`/`confirm()`/`dialogs.folder`, Renderer:
  `askDialog()`, `pickImage()`. Bestätigt der Renderer nicht binnen 1,5 s, kommt der Systemdialog; verschwindet das
  Fenster, gilt „Abbrechen“. `files/browse.ts` listet nur, solange eine Auswahl läuft (`isPicking`), und schaut von
  selbst nie in geschützte Ordner.
- Startprofile (`TabGroup.runs`, `shared/run.ts`, nur in den App-Daten, Umgebung unverschlüsselt): `main/run/RunManager.ts`
  führt sie in eigenen ptys aus (Kennung `run:<gruppe>:<profil>`, `isRunId`; kein Tab), immer im Projektordner. Stoppen =
  ⌃C → SIGTERM → SIGKILL, danach übrige Kindprozesse (`reap`). Oberfläche: Adresse aus der Ausgabe, wenn der Port dem
  Prozessbaum gehört (`lsof`), sonst der Port, der HTML liefert; fremde Ports (Gradle-Daemon, Docker) erst nach 10 s.
  Vorschläge `suggest.ts` aus `readBuilders`: Start im Projektordner (`dev`) ist der Hauptvorschlag, Teile (`dev:web`,
  einzelne Ordner) kommen danach. Mehrere Oberflächen eines Monorepos → `RunState.pages`, wählbar; `TURBO_UI=false`. Renderer `run/` (Zeilen in der Seitenleiste, Sicht `run`, Einstellungen).
- Vorschau (`main/run/Previews.ts`): Seite und DevTools als `WebContentsView` über dem Fenster, Flächen meldet
  `plugins/nativeSlot.ts` (auch `UrlView`); Screenshots der Dev-Hooks zeigen sie nicht (`cmd:winstate` nennt die Lage).
  Cookies je Projekt. Fehler aus `console-message` und `webRequest`, nicht über das DevTools-Protokoll. Was an Claude
  geht, läuft durch `plain()` (`report.ts`): Steuerzeichen aus der Seite könnten sonst die Einfügung im Terminal beenden.
- Geteilte Ansicht: `GroupEditor.active` = links, `right` = rechts, `focus` = Hälfte, auf die sich Öffnen, Speichern und
  Statuszeile beziehen. Die offene Datei ist daher `currentPath(g)`, nicht `g.active`. Reiter sind gemeinsam, je Hälfte
  ein `EditorPane.tsx`. Vorschau (Markdown mit marked + DOMPurify, SVG) über `OpenFile.view`.
- Änderungen eines Sprachservers laufen über `lsp/workspaceEdit.ts` (erst alles prüfen, dann ändern; geschlossene Dateien
  direkt auf der Platte), Monaco wendet nur solche an, die allein offene Dateien treffen (`needsDisk`). `renamePath` fragt
  vorher `willRenameFiles` (Importe), `moveOnDisk` benennt nur um.
- Probleme im ganzen Projekt: `files/check.ts` (`tsc --noEmit` des Projekts, Zwischenstand in `userData/check`) und
  Diagnosen geschlossener Dateien (`diagnosticsUnder`); aus geschlossenen nur Fehler. Läuft, wenn Claude fertig ist oder
  „Probleme“ offen steht (`projectCheck.ts`). Suchfilter: `shared/globs.ts`, in ripgrep als Ignore-Datei statt `--glob`
  (höbe `.gitignore` auf).
- Eingebauter Browser je Tab (`main/browser/BrowserViews.ts`, Renderer `browser/`): `WebContentsView` mit einer
  gemeinsamen Session `persist:browser` (einmal anmelden), ohne Preload, Downloads → Standardbrowser. Terminal-Links:
  Klick = Standardbrowser, ⌘-Klick = stellwerk (Hinweis beim Darüberfahren, `showLinkHint` in `terminal/registry.ts`).
  ⌘-Klick und Pins öffnen geteilt neben dem Terminal (`docked`/`showSplit` in `App.tsx`), außer der Browser des Tabs
  füllt gerade die Fläche (Sicht `browser`). Globus in der Kopfzeile öffnet/schließt ihn (ohne Seite: Startfläche mit
  Adressfeld, Eingabe → `toAddress`). Angeheftete
  Links: `TabState.pins` (Store, `normalizePins`), Zeile unter den Reitern (`PinBar.tsx`, Klick = stellwerk,
  ⌘-Klick = Standardbrowser). Titel von Anmeldeseiten nie übernehmen (`isLoginPage`/`pinTarget`), Main zieht den Titel
  nach, wenn die Seite echt geladen ist (`retitlePin`).
- Plugins (Autoren-Doku `docs/plugins.md`, Schnittstelle `shared/plugin-api.ts`): Main `src/main/plugins/` –
  `manifest.ts` prüft, `PluginService.ts` kennt alle Plugins, `PluginProcess.ts` + `host.ts` = ein `utilityProcess` je
  Plugin (eigener Build-Einstieg `pluginHost`), `api.ts` = einzige Stelle, an der Plugins etwas von stellwerk bekommen
  (Rechte je Aufruf). Renderer `plugins/`; Ansichten heißen dort `plugin:<id>/<view>`. Mitgelieferte Plugins in
  `plugins/` (GitHub, Ressourcen, Datenbank, REST), gebaut von `pnpm build:plugins` nach `out/plugins` (Abhängigkeiten
  gebündelt; `ui-src/` → `ui/app.js`, gemeinsamer Code in `shared/`, in beiden tsconfigs).
  Datenbank (`plugins/database`, standardmäßig aus): Postgres (`pg` + Cursor, Werte als Text), MySQL/MariaDB (`mysql2`),
  SQLite (`node:sqlite`); Verbindungen je Projektordner in `ctx.storage`, Passwörter in `ctx.secrets`, Vorschläge aus
  Spring/.env/docker-compose/SQLite-Dateien (`detect.ts`). Oberfläche ohne Framework: Baum, virtualisiertes Grid,
  Konsole mit CodeMirror. Nur-Lesen wird zusätzlich in der Datenbank-Sitzung gesetzt; SSH-Tunnel fehlen noch.
  Postgres-Abfragen je Verbindung nacheinander (`serial`, pg 9 reiht nicht mehr ein). SQLite läuft in einem eigenen
  Kindprozess (`sqlite.worker.ts`, Electron mit `ELECTRON_RUN_AS_NODE`): `node:sqlite` ist synchron und kennt kein
  Unterbrechen, Abbrechen beendet den Prozess (wartende Aufrufe gehen an den neuen). `*.worker.ts` baut
  `build-plugins.mjs` als eigenen Einstieg. Bearbeiten im Grid nur mit Primärschlüssel: Änderungen sammelt
  `tableTab.ts`, `shared/edit.ts` baut parametrisierte Anweisungen, Main führt sie über eine eigene Verbindung in einer
  Transaktion aus und rollt zurück, wenn eine nicht genau eine Zeile trifft. Secrets erst beim Verbinden lesen, nie beim
  Start der Ansicht (sonst wartet sie auf den Schlüsselbund-Dialog).
  ER-Diagramm (Reiter je Schema, `diagramTab.ts`, Kern in `ui-src/diagram/`): Daten in einem Aufruf (`Session.graph`),
  Anordnung über Cytoscape headless (`layout.ts`; Ebenen = dagre je zusammenhängender Gruppe, organisch = fcose;
  ELK wäre besser, ist aber EPL-2.0), gezeichnet wird selbst: `scene.ts` erzeugt Formen mit Farbrollen, daraus werden
  Ansicht (CSS-Variablen), SVG, PNG (über Canvas) und PDF (`pdf.ts`, eigener Schreiber mit Grundschriften). Export über
  `ctx.ui.saveFile` (Ordnerwahl, nie überschreiben). Stand je Verbindung+Schema in localStorage.
  REST (`plugins/rest`, standardmäßig aus): schreibt von selbst nie ins Projekt. `src/backend.ts` = Ablage einer Sammlung,
  zwei Umsetzungen: `local.ts` (Standard, `ctx.dataDir`) nimmt die Anfragen bei jedem Laden frisch aus der
  OpenAPI-Beschreibung (Datei oder Adresse, Schlüssel = Methode + Pfad) und speichert nur Abweichungen je Feld und eigene;
  `bruno.ts` öffnet vorhandene Bruno-Sammlungen (`bruno.json`, `.bru`), legt aber keine an. Fehlt ein Wert für Anmeldung
  oder gemeinsame Header, wird ohne sie gesendet (`skipped`), fehlt er in der Anfrage selbst, nicht. Reine Teile in
  `shared/` (`bru.ts` lässt Unbekanntes unverändert, `request.ts`, `assert.ts`, `curl.ts`, `openapi.ts`). Gesendet wird mit
  Electrons `net.request` im Plugin-Prozess; Weiterleitungen folgt `send.ts` selbst und gibt fremden Hosts keine
  Zugangsdaten. JSON nie über `JSON.parse`/`stringify` umformen (rundet große Kennungen), sondern `shared/json.ts`.
  Geschrieben wird nur, was sich gleich wieder lesen lässt (`printSafely`). Skripte aus `.bru` laufen nie, Prüfungen sind nur Pfade und Vergleiche.
  OpenAPI-Datei wählen: `ui-src/filePicker.ts` (Ordner einzeln über `browse`, vermutete Dateien obenan).
  Geheime Werte stehen in `ctx.secrets`, in der Datei nur ihr Name (`vars:secret`). Jeder Pfad läuft durch `inside()`.
  Installation aus GitHub-Releases (`install.ts`): `owner/repo` = neuestes Release, `owner/repo#name` = neuestes Release
  mit Tag `name-v…` (Mono-Repos). Private Repos: erst ohne Token, bei 401/403/404 erneut mit `gh auth token`; der Token
  geht nur an api.github.com, die Weiterleitung zum Asset folgt ohne ihn (Nodes `fetch`, `net.fetch` kann kein
  `redirect: 'manual'`).

- Language Server im Editor (Java, Kotlin, Spring Boot, TypeScript/JS, Vue, Svelte, Astro, Python (+ Ruff), Rust, Go,
  C/C++, Swift, PHP, Ruby, C#, Dart, Zig, Lua, Elixir, Haskell, Scala, Terraform, OCaml, Clojure, Markdown, YAML, XML,
  Shell, Dockerfile, JSON, SQL): Main `src/main/lsp/`
  startet je Gruppe und Sprache einen Server und reicht JSON-RPC nur durch (`LspManager`, Starts je Server
  nacheinander). Java = Eclipse jdtls (`jdtls.ts`: JDK ≥ 21, Download nach `userData/lsp/jdtls`, Lombok als Agent,
  `.project`/`.classpath` nur im Arbeitsbereich `jdtls-data/v2-…`, nie im Projekt). Übrige aus npm (`servers.ts`,
  feste Versionen, beim ersten Bedarf mit dem npm des Nutzers nach `userData/lsp/npm`, laufen mit Electrons Node via
  `ELECTRON_RUN_AS_NODE`): TypeScript über typescript-language-server mit dem tsserver des Projekts (sonst TS 5.9 –
  nicht der native Server von TS 7, der kennt `baseUrl` nicht), SQL über den Postgres Language Server mit der
  Verbindung aus Spring-Konfiguration bzw. `.env` (`datasource.ts`, Konfiguration in `userData/lsp/sql/`). Renderer
  `editor/lsp/`: `servers.ts` (je Sprache: Monaco-IDs, Einstellungen, proaktiver Start bei pom.xml/tsconfig),
  `session.ts` (Sitzungen, Push- und Pull-Diagnosen, alle Provider), `protocol.ts` (LSP ⇄ Monaco). Monacos eigene
  TS/JSON-Dienste sind beim Start abgeschaltet (sonst doppelt; Monaco liest das nur vor dem ersten Modell).
  Symbolsuche ⌘O (`SymbolSearch.tsx`, `workspace/symbol` aller Server der Gruppe). Semantische Färbung: Provider erst
  anmelden, wenn die Legende des Servers bekannt ist (Monaco merkt sich die erste), Regeln je Tokenart in `monaco.ts`.
  Mehrere Änderungen in einem Monaco-Ereignis → voller Text an den Server (Reihenfolge der Bereiche nicht verlässlich).
  ⌃⌥O = eigener Befehl „Optimize Imports“ (TypeScript: erst unbenutzte entfernen, dann ordnen).
  Inlay Hints (Parameternamen bei Literalen; Java `inlayHints`, TypeScript `typescript.inlayHints`, Kotlin
  `jetbrains.kotlin.hints` über `workspace/configuration` – ohne Antwort zeigt kotlin-lsp keine), Einstellung im Editor.
  Kotlin = JetBrains kotlin-lsp (`kotlin.ts`: Archiv mit eigenem JDK, ~365 MB, nach `userData/lsp/kotlin`, eigener
  `--system-path` je Projekt unter `kotlin-data/`), proaktiv nur bei `.kt`-Dateien; ist er nicht installiert, bietet
  die Statuszeile ihn erst an (`askBeforeInstall`, Zustand `offer`) – viele Projekte haben Kotlin nur in `build.gradle.kts`.
  Mehrere Server je Sprache: Hauptserver (Statuszeile) plus Zusatzserver (`secondary`: ESLint, Tailwind), die nur
  starten, wenn das Projekt sie nutzt (`requires`, geprüft erst nach geladener Dateiliste). Jeder Provider fragt
  seinen Server und prüft dessen Fähigkeit (`provide(cfg, model, cap, …)`). ESLint: nie `experimental.useFlatConfig`
  (lädt `eslint/use-at-your-own-risk`, ab ESLint 10 prüft er dann still nichts), Arbeitsordner = Ordner der nächsten
  Konfiguration (`lsp/eslint.ts`). Tailwind schickt den Ersetzungsbereich in `itemDefaults` (`withItemDefaults`).
  Astro ist eine eigene Monaco-Sprache (HTML-Grammatik, `monaco.ts`), der Server bekommt `typescript.tsdk`.
  Spring Boot Tools (`lsp/spring.ts`, Zusatzserver für Java, `application*.yml`/`.properties`): Server und
  jdtls-Erweiterungen aus der VS-Code-Erweiterung (Open VSX, feste Version + SHA-256, nach `userData/lsp/spring`).
  Bei Spring-Projekten installiert Main sie vor dem Start von jdtls (die Erweiterungen gehen als `bundles` hinein).
  Der Spring-Server fragt Typen/Classpath als `sts/java…` an → Renderer reicht sie als `workspace/executeCommand`
  an jdtls weiter, Rückrufe von jdtls (`workspace/executeClientCommand`) an den Spring-Server (`wireSpring`).
  Erst wenn jdtls das Projekt kennt: `sts.vscode-spring-boot.enableClasspathListening` (`linkSpring`).
  `accepts` begrenzt, welche Dateien ein Server bekommt; Zusatzserver färben nie semantisch.
  XML = Eclipse LemMinX mit lemminx-maven (`lsp/xml.ts`, Jars aus repo.eclipse.org mit SHA-256, Classpath-Start):
  pom.xml-Vervollständigung (Abhängigkeiten, Versionen, Plugins), Hover, Prüfung; formatiert nie.
  Aufruf-/Typhierarchie (⌃⌥H/⌃H, Kontextmenü): `Hierarchy.tsx` (Baum, Kinder erst beim Aufklappen) über
  `prepareHierarchy`/`hierarchyChildren` in `session.ts`. Werkzeug-Reiter im unteren Panel (`BottomPanel` `panes`):
  ein Werkzeug ruft `requestPane(groupId, id)` (`toolPanes.ts`), die Editor-Sicht öffnet Panel und Reiter.
  Code Lenses: Verwendungen/Implementierungen der Hauptserver (jdtls, TypeScript – braucht die Client-Fähigkeit
  `textDocument.codeLens`), Titel übersetzt (`lensTitle`); „▶ Ausführen“ über Tests (`testLens.ts` findet JUnit,
  Vitest/Jest, pytest im Text). Den Befehl baut nur Main (`files/tests.ts`: Maven/Gradle mit Wrapper, Vitest/Jest über
  den Paketmanager, pytest aus `.venv`; Namen geprüft) und startet ein Terminal der Gruppe. Einstellung „Code Lens“.
  Git im Editor-Kontextmenü außerdem: Annotieren (`git blame` → Text in der Zeilennummern-Spalte, aus beim
  Bearbeiten), Verlauf der Datei (`History.tsx`, Reiter „Verlauf“: Git-Commits mit `--follow` und lokale Stände),
  Mit Branch vergleichen. Diff gegen beliebige Stände: `DiffKind` `rev:<ref>`/`local:<id>` + `diffSource`
  (`showDiffAgainst`), Revisionen nur über `isSafeRev`. Lokaler Verlauf (`files/history.ts`, `userData/history`):
  beim Speichern, vor dem Zurücksetzen und wenn eine Änderung von außen den Editor ersetzt (`syncFromDisk`).
  Eigenständige Server (`lsp/system.ts`): rust-analyzer, gopls, clangd, sourcekit-lsp, marksman – zuerst aus PATH der
  Login-Shell/`xcrun`/`~/go/bin`, sonst rust-analyzer und marksman als feste Version mit SHA-256 nach `userData/lsp/bin`;
  fehlt einer und ist nicht ladbar → Fehler `missing` mit Installationshinweis. TOML hat keinen Server (die npm-Version
  von taplo enthält ihn nicht). Vue 3: `@vue/typescript-plugin` im tsserver (`paths.vuePlugin` → `plugins` von
  typescript-language-server, .vue auch beim TypeScript-Server); `tsserver/request` des Vue-Servers →
  `typescript.tsserverRequest` → `tsserver/response` (`wireVue`, Parameter doppelt verpackt: `[[id, Befehl, Arg.]]`).
  PHP = Phpactor-Phar (Download nur, wenn `php` da ist; Start `php phpactor.phar language-server`). Ruby, C#, Dart, Zig,
  Lua, Elixir, Haskell, Scala, Terraform, OCaml, Clojure, Ruff nur mit vorhandener Toolchain (`alternatives` z. B.
  solargraph), sonst Hinweis in der Statuszeile. Speicher: Server, die nicht proaktiv zum Projekt gehören, werden 10 Min.
  nach der letzten geschlossenen Datei beendet (Zustand `idle`, startet beim nächsten Öffnen; `scheduleIdle`).
  Ohne Plugin wird der TypeScript-Server nach dem Start von Vue neu gestartet. Hauptserver einer Sprache =
  `serverForLanguage` (eigene Sprache zuerst, `.vue` → Vue). Vue/Svelte/Astro sind eigene Monaco-Sprachen (HTML-Grammatik).
  Sprachserver aus Plugins: Manifest `contributes.languageServers` (Programm aus PATH, Recht `exec:<programm>`),
  Schlüssel `plugin:<plugin>/<id>` statt eines eingebauten Namens (`LspLang`); Main fragt den Startbefehl beim
  PluginService (`languageServer`, nur eingeschaltet + Zustimmung), der Renderer ergänzt/entfernt die Konfiguration
  aus dem Plugin-Stand (`syncPluginServers`). `lspStop` beendet nur den genannten Server.
- Debugger (Java): java-debug (`lsp/javaDebug.ts`, Jar aus vscode-java-debug, Open VSX + SHA-256) geht als `bundles` in
  jdtls. Main `debug/DebugManager.ts` verbindet sich nur mit dem Debug-Server auf 127.0.0.1 (Port von
  `vscode.java.startDebugSession`) und reicht DAP durch; Renderer `editor/debug/debug.ts` spricht DAP (initialize →
  launch → nach `initialized` setBreakpoints → configurationDone), `DebugView.tsx` = Reiter „Debug“. Start über Code
  Lens „▶ Ausführen | 🐞 Debuggen“ über `main` (`vscode.java.resolveMainMethod`), Classpath/JDK über jdtls.
  Breakpoints je Projektordner in localStorage, Klick in die Glyph-Spalte bzw. ⌘F8, wandern beim Bearbeiten mit.
  Tasten wie IntelliJ (F9/F8/F7/⇧F8/⌘F2) nur mit Kontext `stellwerkDebugging`.
- Git im Kontextmenü des Editors (`CodeEditor.tsx`): Änderungen anzeigen, ausgewählte Zeilen zurücksetzen (⌥⌘Z,
  `revertLines` in `shared/textdiff.ts`), Datei auf letzten Commit zurücksetzen (nur im Editor, ⌘Z geht), stagen.
  `processId` = PID von Main: Server beenden sich mit stellwerk. In Dev legt Hot-Reload von `session.ts` die
  Beobachter doppelt an – nach Änderungen dort die App neu starten.
- Formatieren (`files/format.ts`, `detectFormatter`): immer der Formatierer des Projekts – Spotless für JVM-Dateien
  (Maven/Gradle, IDE-Hook über stdin/stdout, die Datei auf der Platte bleibt unberührt), sonst Biome, sonst Prettier.
  Language Server formatieren nie; Monacos eigener Formatierer nur auf ausdrücklichen Befehl, wenn das Projekt keinen hat.
- Geräte im lokalen Netz (Beta, standardmäßig aus: ohne Einschalten kein Port, keine Suche, kein Schlüssel, kein
  Eintrag in der Seitenleiste – nur Menü Shell › „Geräte im WLAN (Beta)…“; eingeschaltet Eintrag „Geräte“ unten
  in der Seitenleiste; Protokoll
  `docs/remote-protocol.md`, gemeinsame Grundlage für späteren Vermittlungsserver und iOS-App in eigenen Repos): Main
  `src/main/remote/` – `RemoteService.ts` ist der Kern und kennt nur `RemoteDeps` (kein Electron, keine Dateien; so
  könnte es ein Plugin werden, Plugins bekommen das bis dahin nicht), `setup.ts` verdrahtet (Schlüsselbund, IPC),
  `link.ts` = eine Verbindung (Hallo → Kopplung oder Noise-Handshake → verschlüsselte JSON-Nachrichten in Stücken),
  `noise.ts` = Noise_KK_25519_AESGCM_SHA256 auf `node:crypto` (ChaCha20 fehlt in Electrons Node; geprüft gegen den
  Testvektor in `test/fixtures/`), `pairing.ts` = Kopplung mit Festlegung und sechsstelligem Code, den man auf beiden
  Geräten vergleicht, `transport.ts` WebSocket (nur lokale Adressen, kein `Origin`), `discovery.ts` Bonjour
  `_stellwerk._tcp` (dazu Adresse von Hand). Gerätekennung = Fingerabdruck des Schlüssels. Entfernte Terminals heißen
  `remote:<gerät>:<tab>` (`isRemoteId`) und laufen über `ptyWrite`/`ptyResize`/`ptyData` und die xterm-Registry
  (`setFixedSize`, `setReadOnly`). Lesen zeigt die Größe des Ursprungs; beim Fernsteuern gilt die des steuernden
  Geräts, Main ignoriert solange `ptyResize` des eigenen Fensters (`localResize`). Eingaben nimmt der Ursprung nur vom
  steuernden Gerät an, je Tab eines. Kopplungen von außen nur, solange die Geräte-Ansicht offen ist (`setPairable`);
  der Bestätigen-Knopf hat nie den Fokus. Wer antwortet, gilt erst als verbunden, wenn die erste verschlüsselte
  Nachricht ankam (die erste Handshake-Nachricht ist wiederholbar), und `onOpen` prüft die Kopplung erneut. xterm für
  entfernte Tabs beantwortet keine Abfragen (`muteQueries`), sonst landeten die Antworten als Eingabe am Ursprung. Zugeschaut wird nur, solange die Sicht offen ist. Fehlgeschlagene Verbindungen
  löschen nie eine Kopplung (nur die verschlüsselte Nachricht `unpaired`). Unbekannte Nachrichtentypen übergehen –
  darüber wächst das Protokoll. Übernehmen (`remote/handoff.ts`): Session-Dateien über `claude/sessionFiles.ts` in den
  Ordner-Schlüssel des Zielprojekts (Projekt = Gruppe mit demselben `origin`, `repoKey`), Start mit
  `claude --resume <id> --fork-session` (`CreateTabOptions.forkSession`), der Tab am Ursprung bleibt offen. Code-Stand
  nur auf Wunsch und nur gefahrlos (`git/handoff.ts`: Ziel ohne offene Änderungen und ohne angefangenen Vorgang, HEAD
  des Ziels = Basis des Bundles, nur Vorspulen, Patch erst `--check`, neue Dateien überschreiben nichts und bleiben
  im Repo; ignorierte Dateien, Submodule, LFS und Links kommen nie mit). Alles daran gilt als feindlich: keine Hooks
  (`QUIET`), Links in Commits/Patch → `special`, Pfade ohne `.git` auf jeder Ebene (`safeRepoPath`), Prüfung der
  neuen Dateien unmittelbar vor dem Schreiben (`freeSlot`, `O_NOFOLLOW`), Session-Kennung nur als UUID. Erst die
  Session, dann der Code; `partial` = Commits da, offene Änderungen nicht. Alles vom anderen Gerät wird beim Empfang
  geprüft (`shared/remote.ts`); der Text des Gruppen-Hooks wird nie übertragen. Testen: zwei Instanzen mit
  `STELLWERK_USER_DATA` + `CLAUDE_CONFIG_DIR`; Bonjour braucht dafür das echte Netz. macOS fragt nach dem lokalen Netz
  (`NSLocalNetworkUsageDescription`, `NSBonjourServices` in `electron-builder.yml`).
- Projekte auf anderen Rechnern (Menü Shell › „Projekt auf anderem Rechner öffnen…“ und „Projekt im Dev Container
  öffnen…“, Nutzer-Doku `docs/remote-projects.md`): `TabGroup.host` (`shared/host.ts`: SSH-Ziel, Container – auch auf
  einem SSH-Server (`via`) und als bestimmter Nutzer (`user`) –, WSL-Distribution; fehlt = dieser Rechner). Die
  Oberfläche bleibt hier, Dateien, git und Prozesse laufen dort. `main/host/services.ts` ist alles, was stellwerk auf
  dem Rechner eines Projekts tut (ohne Electron, nur übertragbare Werte): Dateien, Suche, git samt Git-Sicht,
  Erkennung der Tabs, Sprachserver, Startprofile, Zeiterfassung, Upload. Lokal ruft `index.ts` es direkt, für einen
  Host der Agent `src/agent/` (eine Datei, `scripts/build-agent.mjs` → `out/agent/agent.cjs`). `svc(groupId)` in
  `index.ts` liefert die richtige Seite; neue Zugriffe auf den Projektordner gehören in `services.ts`, nie als
  `fs`-Aufruf in einen Handler.
  `HostManager.ts` sucht auf dem Host ein Node ≥ 20 (bietet sonst an, eines nach `~/.stellwerk-server/node` zu laden,
  feste Version + SHA-256, nur Linux mit glibc), überträgt den Agent nach `~/.stellwerk-server/<hash>/` und startet ihn
  über `hostCommand()` (ssh, `docker exec`, `wsl.exe`). Leitung = JSON-Zeilen über stdin/stdout (`rpc.ts`), in beide
  Richtungen (Rückfragen der Git-Sicht kommen als `confirm` zurück); alles vor `READY_MARK` ist Text der Shell. SSH
  teilt sich je Host eine Verbindung (`ControlPath` in `/tmp/stellwerk-<uid>`, nicht unter Windows): eine Anmeldung im
  Terminal reicht auch für den Agent (`connectHost`, `loginHost`).
  Terminals: Hat der Host `python3`, führt sie ein eigener, abgekoppelter Prozess dort (`agent/keeper.ts`, Unix-Socket,
  Protokoll `KEEPER_PROTOCOL` – stabil halten, ein Halter überlebt Updates). Sie laufen weiter, wenn die Leitung
  abreißt oder stellwerk endet; der Tab hängt sich wieder an und bekommt die letzte Ausgabe (`TabHosts.openPty`,
  `hostChanged`). Lief das Terminal schon, wird der Startbefehl nicht erneut getippt. Ohne `python3` ist das Terminal
  ein lokales pty mit `ssh -tt`/`docker exec -it`/`wsl.exe` (`terminalScript()`) und endet mit der Verbindung; der Tab
  bleibt (`lost`) und setzt die Session danach fort. Den Tab erkennt der Agent an `STELLWERK_TAB_ID` in
  `/proc/<pid>/environ` (`inspect/Inspector.ts`, dieselbe Erkennung wie lokal; die jüngste Shell gilt, ältere sind
  Waisen von `docker exec` und werden beendet; ohne `ps` liest er `/proc`). Ein Tab wechselt nur zwischen Projekten
  desselben Hosts (`mayJoin`).
  Ports: `HostManager.forward()` öffnet einen lokalen Port (127.0.0.1 und ::1, möglichst dieselbe Nummer), die Bytes
  reisen über die Leitung des Agents (`net` in `services.ts`, nur 127.0.0.1 des Hosts) – gleich für ssh, Container und
  WSL. Startprofile laufen über `RunDeps.remote` (`RunSide`): Prozesse, Ports und Seiten liegen drüben, gezeigt wird
  die weitergeleitete Adresse. Der Debugger verbindet sich über dieselbe Weiterleitung.
  Dev Container (`TabGroup.devcontainer` = lokaler Ordner): `devcontainer up` der offiziellen CLI (aus PATH, nicht
  mitgeliefert) läuft sichtbar in einem Tab, das Ergebnis (`parseDevContainerUp`) nennt Container, Nutzer und Ordner.
  Läuft der Container nicht mehr, fährt „neu verbinden“ ihn wieder hoch; eine neue Kennung zieht das Projekt um
  (`TabManager.rehost`).
  Auf Hosts gibt es nicht: Plugins, Sync und Geräte im WLAN (`localState()` hält Host-Projekte aus allem heraus, was nur
  lokale Ordner kennt), Limits aus Claudes Statusline. Hosts sind Linux; ein Mac als Ziel hat kein `/proc`. Testen:
  `test/host.test.ts` fährt den Agent über `wrap` in einer lokalen Shell; echt mit `docker run -d node:22-slim sleep
infinity` und einer Gruppe mit `host` in `state.json`, SSH gegen einen Container mit sshd.
- Sync zwischen Geräten (Beta, aus bis zum Einrichten; Menü Shell › „Sync zwischen Geräten…“, Protokoll
  `docs/sync-protocol.md`): Briefkasten-Dienst `services/sync/` (Node ohne Pakete, startet als `node server.ts` – nur
  löschbare TypeScript-Syntax!), Main `src/main/sync/`: `SyncService.ts` ist der Kern und kennt nur `SyncDeps`, `doc.ts`
  reine Rechnung (Zusammenführen, Pfade, Prüfung), `crypto.ts` Schlüssel und Sync-Code, `sessions.ts` Blöcke, `setup.ts`
  verdrahtet. Projekte und Einstellungen (`SYNC_SETTINGS`, aus dem Renderer `SYNC_LOCAL_KEYS`) gelten auf allen Geräten;
  neue Einstellungen dort eintragen. Tabs und Claude-Sessions schreibt nur das aktive Gerät, „Hier weitermachen“
  (`take`) wechselt. Erst in den Briefkasten schreiben, dann hier anwenden, dann merken (`userData/sync/memory.json`) –
  andersherum gälte Fremdes als eigene Änderung. Projekte haben je Gerät eigene Gruppen-Kennungen und Ordner
  (`Memory.groups`). Terminals, in denen etwas läuft (`idleTabs`), schließt oder ersetzt `TabManager.takeTabs` nie. Gemerkt wird immer erst
  nach `store.flush()` (`remember`), und ein angemeldeter Wechsel steht bis zum Öffnen der Tabs als `pending` fest. Testen: zwei
  Instanzen mit `STELLWERK_USER_DATA` + `CLAUDE_CONFIG_DIR` und `--use-mock-keychain` gegen einen lokalen Dienst.
  Zeiten gehen von jedem Gerät mit, auch vom nicht aktiven (`SyncService.syncTime`, Eintrag `t:<gerät>`): der Sync
  reicht nur Teile durch (`timeOut`/`timeIn`), den Inhalt kennt allein die Zeiterfassung (`time/journal.ts`). Ein Gerät
  veröffentlicht seine eigenen fertigen Blöcke je Monat (UTC), Änderungen an fremden Blöcken als Teil `edits`; je Block
  gewinnt die jüngste Änderung (`at`), der Eigentümer veröffentlicht das Ergebnis. Unveränderte Monate müssen Byte für
  Byte gleich bleiben (sonst lädt der Sync sie neu hoch) – deshalb liegt das Veröffentlichte unter `time/journal/<box>/`
  und nur der laufende und der vorige Monat sowie Berührtes (`touch`, `touchId`) werden neu gerechnet. Zeiten anderer
  Geräte liegen in `time/remote.json`; ein anderer Briefkasten verwirft beides. Beim Aufräumen der Blöcke zählen die
  Zeiten aller Geräte als benutzt (`timeBlobs`).
- Anonyme Nutzungsdaten (`shared/stats.ts`, Store `stats`, aus bis zur Zustimmung, Menü Shell): höchstens wöchentlich an
  `/v1/stats` des Sync-Dienstes, nur Bereiche, Schalter, mitgelieferte Plugins und das System (`systemInfo`: Plattform,
  Betriebssystem mit Hauptversion, Paketart, unter Linux Wayland/X11; unbekannte Distributionen heißen `other`), nie
  Namen, Pfade oder Kennungen. Gezählt wird in der Tabelle `stat` des Dienstes, lesen mit `STATS_TOKEN`. Der Dialog zeigt
  genau, was gesendet wird. Neue Angaben auch in `STATS` (`services/sync/server.ts`) eintragen und den Dienst zuerst
  ausrollen: er weist Berichte mit unbekannten Angaben ab (die App sendet dann noch einmal ohne `SYSTEM_KEYS`). Das Land
  nennt nie der Bericht: der Dienst leitet es aus der Adresse ab (`COUNTRY_DB`, `loadCountries`) und zählt nur es; der
  Zustimmungstext sagt das. Öffentlich sind die Zähler unter `/v1/stats/public` (`PUBLIC_STATS=1`), Werte unter fünf
  Berichten je Woche heißen dort `other`; das Dashboard dazu liegt auf der Website, nicht im Dienst. Sicherung: `BACKUP_DIR` schreibt täglich ein
  Abbild der Datenbank (`backup()` aus `node:sqlite`); die laufende Datei zu kopieren ergäbe keinen sicheren Stand. Im
  Entwicklungsmodus nur mit `STELLWERK_STATS_URL`. Der Sync nimmt die Zustimmung nie mit.
- Diktat (`⌘⇧D`, Mikrofon unten rechts im Terminal): nativer Helfer `native/speech/main.swift` (Apples
  Spracherkennung), gebaut von `scripts/build-native.mjs` nach `out/native/`, im Paket als `extraResources`; Main
  `speech/dictation.ts`, Renderer `terminal/dictation.ts`. Steht schon etwas in der Zeile, kommt der Text nach einem
  Soft-Break (ESC+CR). Die Nutzungstexte für Mikrofon/Spracherkennung stehen in `electron-builder.yml` (`extendInfo`).

## Fallstricke

- „Über stellwerk“ ist ein eigener Dialog (`dialogs/AboutDialog.tsx`), nicht `role: 'about'`: das Fenster von macOS kann
  keine Links. Den zweiten Vollbild-Eintrag, den macOS selbst ergänzt, schaltet `NSFullScreenMenuItemEverywhere` ab.
- xterm gibt seinem Wurzelelement selbst die Klasse `terminal` – eigene CSS-Klassen nie `.terminal` nennen.
- WebGL im Terminal: Chromium hält je Fenster nur rund 16 Kontexte. Nur gezeigte Terminals bekommen einen, die acht
  zuletzt gezeigten behalten ihn (`giveWebgl` in `terminal/registry.ts`); ohne ihn zeichnet xterm Blockzeichen mit Lücken
  zwischen den Zeilen. Wer ein Terminal zeigt, ruft `attach`/`attachOnly` (verdeckte Tabs `attach(…, false)`).
- Suche im Terminal (⌘F, `terminal/search.ts`): Leiste als DOM am Host des Terminals, zieht mit ihm um. Das Menü zeigt
  das Kürzel nur an (⌘F gehört sonst Monaco und der PDF-Ansicht); außerhalb von macOS ohne Kürzel.
- Toasts laufen nicht ab: sie bleiben bis Klick, ×, Öffnen des Tabs oder beantworteter Nachfrage (`notify/Notifier.ts`).
- Claude-Status in `sessions/<pid>.json`: `busy`, `idle`, `waiting` (+ `waitingFor: "permission prompt"`), `blocked`.
- Testen ohne Bildschirmaufnahme-Recht: Dev-Hooks (`STELLWERK_DEV_DIR`, siehe README).
- Limits live: `claude/statusline.ts` trägt beim Start ein Skript als `statusLine` in Claudes `settings.json` ein
  (fremde Statusline wird verkettet und beim Abschalten wiederhergestellt); neuere Daten schlagen `.claude.json`.
- Gruppen-Abstimmung: jede Tab-Shell hat `STELLWERK_TAB_ID`; `groupContext.ts` schreibt je Tab
  `userData/group-context/<tab>.txt`, `claude/hooks.ts` trägt einen SessionStart/UserPromptSubmit-Hook ein, der sie
  ausgibt (bei Prompts nur nach Änderung). Kein Live-Status im Text, sonst kostet jeder Prompt Tokens.
  Nachrichten zwischen Sessions liest `transcript.ts` (`SendMessage` bzw. `<cross-session-message>`).
- Konflikte (`conflicts.ts`): `transcript.ts` sammelt je Session die Pfade aus Edit/MultiEdit/Write/NotebookEdit
  mit Zeitpunkt; Konflikt = zwei Sessions einer Gruppe haben dieselbe Datei nach ihrem letzten Commit geändert und
  sie ist laut `git status --porcelain` offen → `TabState.conflicts`. Ohne Konflikt bleibt der Hook-Text ruhig
  (keine Ankündigungen/Bestätigungen, keine Absprachenliste); erst ein Konflikt ändert ihn und löst den Versand aus.
- Installierte App und Dev laufen parallel (`src/main/profile.ts`): Dev hat eigene App-Daten (`stellwerk-dev`), Pfade
  dorthin immer über `profile.userData`. Claudes `settings.json` ändert nur die installierte App
  (`ownsClaudeSettings`); Änderungen an Hook/Statusline daher mit `STELLWERK_USER_DATA` + `CLAUDE_CONFIG_DIR` testen.
  Der Hook findet die Daten der richtigen Instanz über `STELLWERK_DATA_DIR` in der Tab-Shell.
- Claudes `settings.json` nur über `updateSettings()` ändern (Warteschlange, sonst überschreiben sich Einträge).
- Aufbewahrung der Transcripts (Menü Shell › „Claude-Verläufe behalten“, `shared/retention.ts`): setzt Claudes
  `cleanupPeriodDays`; die Wahrheit steht in Claudes `settings.json`, nicht im Store. Claudes Standard (30 Tage)
  entfernt den Eintrag. stellwerks Zeiten überleben das Löschen, Fortsetzen und neues Zusammenfassen einer Session nicht.
- Editor: Sicht gilt nur, solange der Tab aktiv ist, bei dem sie geöffnet wurde (Tab-Wechsel = Terminal sehen).
  Ein xterm-Host hängt nur an einer Stelle: das Terminal-Panel der Editor-Sicht hängt ihn um (`attachOnly`),
  `TerminalView` holt ihn beim Einblenden zurück. `⌘W` geht über den Renderer (Editor schließt die Datei,
  sonst das Terminal). Monaco-Worker per Vite `?worker`, CSP braucht `worker-src 'self' blob:`. TS-Diagnose ohne
  Semantik (kein Projektkontext). Im Dev-Modus sind Monaco als `window.__monaco` und der Editor-Zustand als
  `window.__editor` erreichbar (für `js:`-Dev-Hooks; Seite neu laden blockiert `will-navigate` – App neu starten).
- Geschützte Ordner (`files/guard.ts`): macOS fragt je Ordner einzeln um Zugriff (Schreibtisch, Dokumente,
  Downloads, Library mit iCloud und Daten anderer Apps, Musik, Fotos, Filme). Ist der Gruppenordner das Home oder
  liegt er darüber (`isBroadRoot`), wird er weder gelistet noch beobachtet, durchsucht oder per git status gelesen, und
  es startet dort kein Sprachserver (Code `home`). Wer Ordner durchläuft, überspringt `isProtectedDir`. Neue Scans
  brauchen beide Prüfungen.
- Speichern nie blind: `filesWrite` bekommt den Hash des Stands, auf dem die Änderung beruht (`contentHash`, BOM und
  Kodierung aus `readTextFile`); weicht die Platte ab → `conflict`, der Banner bietet Vergleichen/Übernehmen/Behalten.
  Ungespeichertes meldet der Renderer je Gruppe (`setUnsaved`); Main fragt vor Gruppe auflösen/löschen/Ordner
  wechseln/Beenden und lässt über `saveAll` speichern. ⌘K registriert das Menü nicht (Monaco-Akkorde), das Terminal
  fängt es selbst ab. Native Kontextmenüs aus dem Renderer über `popupMenu`. `TabState.edits` = zuletzt von der
  Session geänderte Dateien (Markierungen im Editor).
- Git-Sicht je Gruppe (`⌘⇧G`, Renderer `git/`): Main `src/main/git/` ist der **einzige** Ort, der dafür git ausführt
  (`run.ts`: feste Argumente ohne Shell, PATH der Login-Shell für Hooks, `GIT_TERMINAL_PROMPT=0`, ohne Terminal).
  Arbeitsordner = Worktrees des Repos im Gruppenordner + Klone aus Tab-Ordnern der Gruppe; jeder `wd` aus dem
  Renderer wird dagegen geprüft, Pfade nur lexikalisch (`rel()`: git folgt Symlinks nicht, ein versionierter Link
  nach außen muss sich stagen lassen). Aktionen je Gruppe nacheinander (nur Fetch läuft daneben); nie `--force`,
  nie `reset --hard`; Verwerfen/Löschen/Abbrechen fragen per Dialog, arbeitet Claude im Ordner, auch.
  Branches/Remotes gehören zum Repo des gewählten Arbeitsordners (`ctx()`: Klon hat eigene, `GitOverview.main`).
  Seitenleiste ohne Symbol-Knöpfe: Klick auf einen Branch/Tag zeigt nur dessen Verlauf, Aktionen stehen ausgeschrieben
  im Kontextmenü (Rechtsklick; Liste aus `git/actions.ts`, beim Stash auch per Klick). Neue Branches immer `--no-track` (sonst folgt einer von `origin/main` eben
  `origin/main` und Push scheitert). Angefangene Vorgänge (`GitOp`: Merge, Rebase, Cherry-pick, Revert) erkennt
  `opState()` am git-Verzeichnis; im Rebase sind ours/theirs vertauscht (Renderer rechnet „meine/eingehende“ um).
  Verlauf = Graph: `log()` liefert Commits in Datumsfolge mit Eltern, `shared/gitgraph.ts` (`layoutGraph`) ordnet
  sie in Spuren, `CommitsPanel.tsx` zeichnet je Zeile ein SVG; neu geladen wird, wenn sich ein Branch-Stand ändert.
  Suche im Verlauf (`GitLogOptions.query`) liefert eine Liste ohne Linien. Einzelne Blöcke (`HunkBar.tsx`): Main
  zerlegt `git diff` der Datei (`splitPatch`), erkennt den Block an seiner `@@`-Zeile wieder und gibt Kopf + Block an
  `git apply` (`--cached`, `--cached -R`, `-R`). Stash-Einträge laufen über ihren Commit-Hash (Nummern verschieben
  sich). Amend fragt nach, wenn der Commit schon auf einem Remote liegt, und pusht danach nie von selbst.
  Offene Änderungen im Weg: Switch, Pull, Merge und Rebase liefern `GitResult.blocked` (Dateien aus `parseBlocked()`)
  statt eines Fehlers, `act()` in `GitView.tsx` öffnet dafür den `BlockedDialog`, der die Aktion mit `local`
  (`smart`/`leave`/`discard`) bzw. `autostash` wiederholt. Neue Dateien im Weg → kein Smart Checkout (Zurückholen
  scheiterte). Eigene Stash-Einträge tragen eine Marke (`stashMark`) und werden nur darüber bzw. über den Hash gefunden –
  den Stash teilen sich alle Worktrees. `left`-Einträge zeigt ein Banner, sobald ihr Branch wieder ausgecheckt ist.
  gits `--autostash` meldet Konflikte beim Zurückholen mit Exit-Code 0 → danach immer `conflictCount()`.
  Branch-Popup im Kopf: `BranchPopup.tsx`, Auswahl in `branchList.ts`; Auschecken läuft überall über `checkout()`.
  Änderungsliste (`ChangesList.tsx`, Aufbau rein in `changesModel.ts`): Ansicht über das Auge-Menü (`changesView.ts`,
  localStorage, für alle Projekte, auch für die Dateien eines Commits): nach Ordnern und/oder Modulen gruppieren,
  Ignoriertes, Häkchen (Standard; Häkchen = gestaged, jede Datei steht einmal da, teils Gestagtes halb) oder getrennt
  nach gestaged/geändert. Module und Ignoriertes lädt `listExtras` nur, wenn die Ansicht sie zeigt.
- Abruf im Hintergrund (`git/autofetch.ts`, Store `autoFetch`, Menü Shell): Repos der Tabs in Projekten, das aktive alle
  5 Min., übrige alle 15, nach Fehlern seltener. Jeder Fetch läuft durch `fetchRepo` (je Repo nur einer gleichzeitig; still =
  ohne Anmeldefenster, ohne `--prune`, ohne FETCH_HEAD). Abstand zum Upstream steht in `GitInfo.ahead`/`behind`, gezeigt von
  `git/Counts.tsx` in Seitenleiste, Git-Reiter und Statusleiste.
- Zeiterfassung (`src/main/time/`, Renderer `time/` + `project/`): `TimeTracker` verlängert je laufender Session
  einen Span (`store.sessionSpans`: Session × Gruppe × Zeitraum – nur Arbeit in stellwerk-Tabs zählt, nicht
  aufräumen). `claude/activity.ts` liest Transcripts inkrementell zu Turns (Cache `userData/time/turns/`; nach
  Plan-Freigabe beginnt ein Umsetzungs-Turn), `blocks.ts` baut Arbeitsblöcke (Pausen < 15 Min., Turns außerhalb
  der Spans fallen weg). Texte: automatisch → `claude -p --model haiku` für geschlossene Blöcke → von Hand.
  Die Zusammenfassung bekommt je Turn den Prompt (samt nachgeschobener, `asides`) und Claudes letzte Antwort
  (`reply`) sowie dessen Rückblicke (`recaps`) – nie nur die Prompts, sonst wird „ok“ zum Titel. Sie entsteht auch
  ohne offene Zeit-Ansicht (`sweep` alle 5 Min.); Blöcke unter 1 Min. ohne Änderung und Commit sind kein Eintrag
  (`isNoise`). Ältere Claude-Texte schreibt `SUMMARY_VERSION` einmal neu;
  Overrides + eigene Einträge in `userData/time/time.json`. Lange Blöcke (≥ 40 Min.) darf Claude dabei in ≤ 4 Aufträge à ≥ 20 Min.
  teilen (`segments`, geprüft in `normalizeSegments`; Abschnitt 2+ hat die id `session:turn`). Session-Titel
  gelten nur für den ersten Block einer Session. Der Kalender bündelt parallele Sessions eines
  Projekts nur in der Anzeige (`stats.bundle`). Farben gegen den dunklen Hintergrund validiert (`useTimeBlocks.ts`).
  CSS-Klassen nicht wie View-Namen nennen (`.times`, `.editor` …) – der Umschalter trägt sie.
  Export (`shared/timeExport.ts`, Knopf in der Zeit-Ansicht): CSV oder JSON des gezeigten Zeitraums, nur Blöcke, die darin
  beginnen; Trennzeichen folgt der Sprache (Semikolon bei Dezimalkomma), Texte gegen Formeln geschützt. Abfragen über
  lange Zeiträume mit `quiet`, sonst fasst Claude alles Alte neu zusammen. `TimeBlock.transcript` sagt, ob das
  Transcript noch liegt: fehlt es, ist „Session öffnen“ aus und ein Satz verweist auf die Aufbewahrung.
- Hell/Dunkel: Main setzt `nativeTheme.themeSource` (Store `appearance`, Menü Darstellung › Erscheinungsbild), CSS
  folgt per `prefers-color-scheme`, xterm/Monaco über `appearance.ts`. Farben nur als Variablen aus `theme.css`
  (Tönungen `rgb(var(--green-rgb) / a)`, Diagramme `--viz-*` je Modus validiert) – keine festen Hex-Werte in CSS.
- Farben der eingebauten Stile fest aus dem Erscheinungsbild (Website-Repo `stellwerk.astro`, Ordner `brand/`), in allen
  Stilen außer IDE (siehe Stil) gleich und nicht einstellbar (keine Akzentwahl; nur Themes aus Plugins ändern Flächen, Text und Akzent, nie Signale): nur im Grundblock oben in `theme.css` (dunkel + hell), Stile setzen sie nie
  (`test/colors.test.ts` prüft Werte und ≥ 3:1 auf jedem Stil-Grund). `--accent` = Gleisblau für Bedienelemente (als Textfarbe immer `--accent-soft`, sonst < 4,5:1)
  (Auswahl, Hover, Buttons, Fokus); Signale nur für Status: `--green` (läuft, fertig, ok, hinzugefügt), `--wait` Gelb
  (wartet auf dich), `--red`, `--off` (inaktiv); `--amber` = Koralle (ausstehend, Konflikt, geändert). Statuspunkte: busy gefüllt + Puls, done gefüllt + Hof,
  idle grüner Ring, pending Koralle-Ring, wartet gelb. Toasts eigene
  Variablen in `toast.css` (`--t-green`/`--t-wait`), gleiche Werte.
- Aussehen vorerst fest: Stil IDE, dunkel Grau (IntelliJ), hell IntelliJ Light – im Menü nur noch Darstellung ›
  Erscheinungsbild (hell/dunkel). `LOOK_STYLE`/`LOOK_PALETTE` in `main/index.ts`, Store `look` immer `app-ide`; Stile,
  Farbschemata und Plugin-Themes bleiben im Code (später evtl. eigene Themes), sind aber nicht wählbar. Bisher:
- Stil (Store `look`): Main schickt `LookSettings` (`IPC.look`), `appearance.ts` setzt
  `data-look`, `data-variant` und `data-palette` auf `<html>`. Drei gleichrangige Stile Classic, IDE, Web-App (`LOOK_STYLES` in `types.ts`,
  Menü-Reihenfolge `LOOK_MENU`). `data-look` = nur interne CSS-Gruppe (`app`
  = Systemschrift, Block `:root[data-look='app']`, Code-Stellen per `--font-mono`), `data-variant` = einzelner Stil
  (Blöcke „Stile im Einzelnen“ in `theme.css`; der Grundblock oben liefert Farben und Rückfallwerte). Stile ändern Flächen, Linien, Text und Schrift. `surface` in `LOOK_STYLES` = `--surface`
  (Terminal/Monaco-Hintergrund). xterm (`CI_*_THEME` in `terminal/registry.ts`) und
  Monaco (`CI_*_COLORS`) haben im Farbschema Blau in allen Stilen dieselben Farben aus dem Erscheinungsbild, nur der Grund kommt vom Stil.
  Auch die Flächen dieser Stile sind Töne daraus (Tinte, Nacht, Schiefer; hell Papier, Stahl). IDE (`app-ide`, früher
  Modern `terminal-modern`, gespeichert und in Plugin-Themes → `app-ide` über `toLookStyle`) = Aussehen von IntelliJ
  (New UI) und einziger Stil mit eigenen Farben: Grautöne und Blau `#3574f0` als `--accent` aus IntelliJs Themes Dark/Light,
  dazu IntelliJs Editor- und Konsolenschema (`IDE_*` in `monaco.ts`/`registry.ts`, gewählt über `ideScheme()` in
  `appearance.ts`); hell IntelliJ Light, Seitenflächen/Linien/Nebentexte etwas kräftiger (sonst kaum lesbar). Dunkel hat jeder Stil zwei Farbschemata (Menü Darstellung ›
  Farbschema, Store `darkPalette` je Stil, aufgelöst als `data-palette`): `ide` = Grautöne von IntelliJ samt dessen
  Editor- und Terminalschema, `blue` = Nacht samt CI-Farben in Terminal und Editor. Ohne Wahl IDE grau, Classic und
  Web-App blau (`defaultPalette`); der Wechsel auf einen anderen Stil verwirft dessen frühere Wahl (`setLook`), er
  beginnt also immer mit seinem Standard. Seitenleiste im Stil IDE = Baum wie in IntelliJ (Einrückung statt
  Führungslinie, Trennlinie je Projekt, Branch/Tokens grau), Tabs bleiben zweizeilig; Blöcke `[data-palette='ide']` je Stil in `theme.css`. Das Blau von IntelliJ als
  Akzent bringt nur der Stil IDE mit, Signale bleiben überall die aus dem Erscheinungsbild. Fenstergrund/Fläche je
  Stil, Modus und Farbschema: `lookGround()`. Classic (`app-classic`; die früheren Stile IDE `app` und macOS
  `app-native` sind darin aufgegangen, gespeichert → `app-classic`) = Reiterleiste, Explorer-Seitenleiste, Statusleiste, Flächen
  Nacht/Papier, Inter und Barlow Semi Condensed (`--font-display`) für Rubriken. Standard für neue Installationen:
  `app-classic` und dunkel (`appearance: 'dark'`, fehlender Wert ebenso; `system` nur, wenn gewählt), dazu beim ersten
  Start die Auswahl hell/dunkel (`LookPicker.tsx`, Store `lookChosen`; fehlt der Wert
  in bestehenden Daten → keine Auswahl). Fehlender, unbekannter oder entfallener Stil (Retro `terminal`, macOS) → `app-classic`,
  Modern und Blöcke → `app-ide`. Statusleiste
  (`StatusBar.tsx`) nur in Classic und IDE sichtbar, außer ein Plugin zeigt dort etwas an. Vollbild: Klasse `fullscreen` am `body`.
- Themes aus Plugins (`shared/theme.ts`): liegen als `<style>` über einem eingebauten Stil (`extends`), nur geprüfte
  Hex-Werte, kein CSS. `SIGNAL_COLORS` dort muss zu `theme.css` passen (`test/theme.test.ts`). Store `theme` bleibt
  stehen, wenn das Plugin fehlt.
- Plugins bekommen nie: Terminal-Ein-/Ausgabe, Transcripts, Claudes Einstellungen, den Text des Gruppen-Hooks (Schutz vor
  eingeschleusten Anweisungen und Token-Kosten). `webview` = iframe unter `stellwerk-plugin://<id>/` mit strenger CSP;
  `url` = `WebContentsView`, liegt über allem HTML → neue Dialoge brauchen die Klasse `.overlay`, sonst verdeckt sie sie
  (`UrlView.tsx`). Beim Anhalten beendet `killFrames` die iframe-Prozesse, sonst läuft eine Endlosschleife weiter.
- Schlüsselbund (`safeStorage`, nur für Zugangsdaten der Plugins) immer über die Async-Aufrufe: ad-hoc signiert fragt macOS
  nach jedem Update erneut, synchron blockiert das die ganze App. Dev und installierte App teilen sich den Schlüssel.
- Texte in der UI kommen aus i18next (`src/shared/i18n.ts`, eine Instanz je Prozess): eine JSON-Datei je Sprache,
  `src/shared/locales/<sprache>.json` (de, en, es, fr, it, pt-BR, ja, zh-Hans), oberste Ebene = Namespace (common, shell,
  editor, git, time, app, claude, plugins, remote). Neue Sprache = nur diese Datei (per Glob gefunden, Menü und Monaco
  ziehen nach), dazu `plugins/*/locales/<sprache>.json`; `test/locales.test.ts` prüft Schlüssel, Mehrzahl und Platzhalter. Englisch ist
  Rückfallsprache und Referenz für die Typen (`i18next.d.ts`). Neue Texte immer in allen Sprachen, Deutsch mit
  Du-Ansprache. React: `useTranslation('<ns>')`, sonst `t('<ns>:key')`; nie `t()` auf Modulebene (Sprache wird erst
  nach dem Laden gesetzt). Datum/Zahlen über `locale()`. `{{context}}` ist in i18next reserviert. Sprache: Store
  `language` (`system` oder Code), Menü Darstellung › Sprache, Wechsel lädt die Fenster neu. Plugins bringen
  eigene Texte mit, aufgelöst im Main (`localize` in `plugins/manifest.ts`).
- Windows (Beta, x64; lief dort noch nie, Tests `test/windows-*.test.ts` laufen überall – Plattform deshalb immer als
  Parameter, `path.win32` statt `path`): Tabs laufen in PowerShell (`pwsh`, sonst `powershell.exe`; `pty/env.ts`).
  Programme nur über `main/proc/program.ts` starten (`findProgram` kennt `.exe`/`.cmd`/`.bat`, `spawnProgram`/
  `runProgram` immer `windowsHide`, `.cmd`/`.bat` über cmd.exe, nie `shell: true`; `killTree` = `taskkill /T /F`, Signale
  gibt es nicht). Pfade nur über `shared/paths.ts` vergleichen und zerlegen (`\` und `/`, Großschreibung egal, auch im
  Renderer). Befehle, die in einen Tab getippt werden: `shellLine`/`quote` (`pty/env.ts`, unter Windows `psQuote`), nie
  `shQuote` direkt. Kein `ps`/`lsof`: ein dauerhaft laufendes PowerShell liefert die Prozessliste (`inspect/winProcs.ts`),
  Ports `netstat`, den Ordner meldet die Shell bei jedem Prompt selbst (OSC 9;9, `pty/cwdOsc.ts`). Gruppen-Hook und
  Statusline sind dort PowerShell-Skripte (`.ps1`, nur ASCII). App (`main/desktop.ts`): `setAppUserModelId` = `appId`
  (sonst passt das Fenster nicht zur Verknüpfung von NSIS), Menüleiste immer sichtbar, die Alt-Taste allein wird
  verschluckt (`before-input-event`; sie nähme dem Terminal den Fokus). Abmelden/Herunterfahren kommt ohne `before-quit`:
  `session-end` am Fenster sichert den Stand, wartet auf nichts. Toasts unten rechts (`notify/place.ts`), bei einer
  Nachfrage blinkt die Taskleiste. Speichern und Store ersetzen Dateien mit Wiederholung (`files/replace.ts`: Virenscanner halten
  sie kurz offen), Namen prüft `files/names.ts` (Gerätenamen, `cmdSafe` für Argumente an `.cmd`). Rechnerkennung des
  Sync aus der Registry (`sync/machine.ts`). Es fehlen: Diktat, Dev-Hooks (kein SIGUSR1/2); Geräte im WLAN ungetestet.
- Menü außerhalb von macOS: was dort im App-Menü steht (Über, Lizenzen, Updates), liegt unter „Hilfe“ (`aboutItems()`).
  Kürzel `Ctrl+Shift+<Taste>` (`key()`), Ausnahmen in `OTHER_KEYS` (`main/desktop.ts`); nie `Ctrl+Alt+<Buchstabe>` (=
  AltGr, das Menü spränge beim Tippen von € an). Kürzel ohne Umschalttaste, die im Terminal der Shell gehören (Ctrl+Z,
  X, Y, G), zeigt das Menü nur an (`shownOnly`). `test/windows-app.test.ts` prüft Doppelbelegungen.

## Releases

Lizenztexte der enthaltenen Pakete: `scripts/licenses.mjs` sammelt sie bei jedem Build (gebündelte Pakete merkt sich
`collectLicenses` in den Vite-Builds, dazu die `dependencies`) → `LICENSES.txt` in der App, Menü › Lizenzen. Bricht ab,
wenn ein Text fehlt oder die Lizenz nicht in `ALLOWED` steht. Neue Vite-Builds brauchen das Plugin auch.

Updates (`main/update/`, electron-updater, `shared/update.ts`): Kanal Stabil = `releases/latest`, Vorab = `develop-latest`;
je Release `latest-mac.yml` + ZIP, `latest-linux.yml`/`latest-linux-arm64.yml` + AppImage, `latest.yml` + Windows-Installer. Nur CI-Builds (`app-update.yml` in der App, gleiche Developer ID), sonst `off`. Lädt im
Hintergrund, spielt beim Beenden ein oder auf Klick (`installUpdate`: fragt, `shutDown()`, dann `quitAndInstall`) – nie
von selbst. Nummern vergibt `scripts/release-version.mjs`: Vorabversionen müssen neuer als das letzte stabile Release sein.

PRs auf `develop`/`main` prüft `.github/workflows/checks.yml` (Linux, ohne Install-Skripte): Typen, Lint, Prettier,
Tests, Plugin-Build. Tests dürfen daher weder Electron noch node-pty noch macOS voraussetzen.

`.github/workflows/release.yml`, nur manuell (Actions-Minuten sparen): Kanal `develop-latest` → Release
`develop-latest` (wird ersetzt), Kanal `latest` (nur von `main`) → `vX.Y.Z` (Patch automatisch oder eingegebene Version).
Jobs: `version` → `mac`, `linux` (x64, arm64; AppImage + deb) und `windows` (x64, NSIS) parallel, nur Artefakte → `release` veröffentlicht alles
zusammen. Probelauf `dry_run` (auch von Feature-Branches): nur `linux` und `windows` (unsigniert, ohne Environment), Pakete bleiben Artefakte des Laufs. Feste Asset-Namen (`stellwerk-macos-arm64.dmg`, `stellwerk-linux-x64.AppImage`, `stellwerk-linux-arm64.deb`, `stellwerk-windows-x64.exe`,
Vorab mit `stellwerk-develop-…`) – Download-Links hängen daran, also nicht umbenennen. Linux: node-pty ohne Prebuilds
(baut beim Install), `/proc` statt lsof, Updates nur fürs AppImage (`APPIMAGE`), `deb.depends` vollständig pflegen
(ersetzt die Standardliste). Unter Wayland kommen Meldungen als Benachrichtigungen des Systems (`notify/wayland.ts`:
dort darf eine App Fenster weder platzieren noch über andere legen). Der Schlüsselbund gilt nur mit GNOME Keyring oder
KWallet als verfügbar (`main/keychain.ts`; Electrons Ersatz `basic_text` wäre Klartext). Sperrt das System
User-Namespaces (Ubuntu 24.04), startet das AppImage ohne Chromium-Sandbox (AppRun von electron-builder), das `.deb`
bringt ein AppArmor-Profil mit. Die CI baut mit
`electron-builder.signed.yml` (erweitert `electron-builder.yml`): Developer ID der rocketbase GmbH, Hardened Runtime,
Entitlements `resources/entitlements.signed.plist` (JIT, Library Validation aus für node-pty, Mikrofon fürs Diktat),
notarisiert über einen App-Store-Connect-API-Key. Secrets im GitHub-Environment `signing` (nur `main`/`develop`).
Windows (`docs/windows-signing.md`): Installer je Nutzer, node-pty aus `prebuilds/win32-x64` (Install ohne Skripte,
`npmRebuild=false`). Signiert wird im Bau über `scripts/sign-windows.mjs` (`win.signtoolOptions.sign`, Azure Artifact
Signing, Anmeldung per OIDC über `azure/login`, kein Secret) – nie nachträglich, sonst stimmt die Prüfsumme in
`latest.yml` nicht. `publisherName` (`CN=rocketbase.io software productions GmbH`) muss dem Zertifikat entsprechen:
daran prüft jede installierte App das nächste Update. Auf Klick installiert er still und startet die App wieder
(`installArgs` in `shared/update.ts`). Im Code: siehe Fallstricke › Windows; node-pty kennt keine Signale, git nicht
`detached`. Auf einem Windows-Rechner lief die App noch nie.
Lokale Builds bleiben ad-hoc (`identity: '-'`, ohne Hardened Runtime). Neue native Helfer oder Rechte → Entitlements
prüfen, sonst startet die signierte App bzw. der Helfer nicht.
