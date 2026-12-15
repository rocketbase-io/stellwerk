# Git-Sicht: Review und Plan

Stand 14.12.2026. Grundlage: Code (`src/main/git/`, `src/renderer/src/git/`) und Screenshots, gereviewt aus Sicht
von Entwickler, Architekt, Tech Lead und PM. Rahmen: **eine** Git-Sicht für alle (keine Rollen-Modi), Main bleibt
der einzige Ort für git und Host-Zugriffe, nie `--force` / `reset --hard`.

**Grundregel (entschieden):** Push, Merge und Approve passieren **nur per Klick des Nutzers** – nie automatisch
und nie durch Claude. stellwerk selbst stößt keine dieser Aktionen ohne Klick an; Claude-Sessions in stellwerk-Tabs
werden per Hook daran gehindert (siehe Phase 3).

## Befund

**Gut:** sichere Ausführung (`run.ts` ohne Shell, geprüfte Pfade/Refs, Aktionen je Gruppe nacheinander, Dialoge
bei Gefahr), saubere Typen, Worktrees als Arbeitsordner, Merge-Vorschau.

**Fehlt**

- Pull/Merge Requests komplett (GitHub, GitLab, andere).
- Bezug Branch ↔ Arbeitsordner ↔ Claude-Session ↔ PR – „wer arbeitet woran“ steht nur als Punkt im Tooltip.
- Konflikte zwischen Sessions (`conflicts.ts`) erscheinen nicht in der Git-Sicht.
- Alltagsfunktionen: Hunk-/Zeilen-Staging, Stash, Weg bei auseinandergelaufenem Pull (nur `--ff-only`),
  Amend (ungepusht), Branch gegen Ziel-Branch vergleichen, Suche im Verlauf, Commit-Details mit Body.
- „Gemergt“ / „veraltet“ an Branches, Tags/Releases als eigene Art (heute sieht `develop-latest` aus wie ein Branch).

**Unübersichtlich**

- Kopf `develop → origin/develop ↑2`, `main ↓27`: ohne Git-Wissen nicht lesbar.
- Getrennte Listen „Arbeitsordner“ und „Branches“, obwohl sie zusammengehören.
- Im Leerlauf ist die halbe Fläche leer („Datei wählen …“), Commit-Dateien unten in zwei Zeilen.
- Fetch links, Pull/Push oben; Fetch-Zeitpunkt nur im Tooltip.

**Architektur**

- Polling aus dem Renderer (Overview 5 s, Changes 3 s) plus eigener Poll im TabManager – zwei git-Pfade, zwei Caches.
- Fetch-Zeitplan im Renderer; Fehler nur als Text (offline/Auth/Timeout nicht unterscheidbar).
- `repo.ts` (712 Zeilen) mischt Erkennung, Lesen und ~20 Aktionen; Caches ohne Aufräumen.

## Zielbild (eine Sicht)

```
┌ Kopf: stellwerk · develop ↑2 „2 Commits nur lokal“ · geholt vor 3 Min ⟳ · [Pull] [Push] ──────────┐
│ Lagezeile: ⚠ 1 Datei von 2 Sessions · 2 ungepusht · 3 PRs offen (1 CI ✗) · 27 nicht released     │
├──────── Arbeit (links) ─────────────────────┬──── Detail (rechts) ─────────────────────────────┤
│ ▾ In Arbeit (Stränge)                        │ gewählter Strang: PR-Status, Timeline             │
│  ● feat/login  PR #42 ✓CI 💬1  ↑1 ✎3        │ (Push · Review · CI · Kommentar)                  │
│     ../wt-login · Claude „Login-Form“ arbeitet│ Tabs: Änderungen │ Commits │ Diff erst bei Auswahl │
│  ● develop  ↑2  Claude ×2  ⚠ Konflikt        │                                                    │
│ ▾ Offene PRs ohne lokalen Ordner             │                                                    │
│  ○ #40 fix/api · anna · wartet auf Review    │                                                    │
│ ▸ Branches (gemergt ✓ / veraltet ⌛ / gone)   │                                                    │
│ ▸ Tags & Releases                            │                                                    │
│ ▸ Remote                                     │                                                    │
└──────────────────────────────────────────────┴────────────────────────────────────────────────────┘
```

Ein **Strang** = Branch mit seinem Arbeitsordner, den Tabs/Claude-Sessions darin und dem PR vom Host.
Pfeile und Hashes bleiben für Entwickler, bekommen aber Klartext („2 Commits nur lokal“, „27 nicht in main“).

## PR/MR-Anbindung (`src/main/forge/`)

- **Erkennung:** Remote-URL (SSH/HTTPS/SCP, Ports, GitLab-Subgroups, `~/.ssh/config`-Alias via `ssh -G`).
  Bekannte Hosts direkt, unbekannte einmal prüfen (`/api/v4/version` GitLab, `/api/v1/version` Gitea/Forgejo,
  `/api/v3/meta` GHE) oder vom Nutzer zuordnen lassen. Forks: `upstream` vor `origin`.
- **Auth (gestuft):** Der SSH-Schlüssel gilt nur für git selbst (fetch/pull/push) – PR-Listen, CI, Reviews,
  Approve und Merge laufen über die HTTP-API des Hosts und brauchen ein Token.
  1. Token aus vorhandener CLI (`gh auth token --hostname`, `glab config get token --host`, `tea`),
  2. sonst einmalig ein Personal Access Token je Host in stellwerk eintragen (Einstellungen › Git-Hosts, mit Link
     auf die Token-Seite des Hosts und vorausgefüllten Rechten), mit `safeStorage` im Schlüsselbund verschlüsselt.
     Rechte: GitHub `repo` (über `gh` vorhanden); GitLab `api` (für Approve/Merge, `read_api` reicht nur zum Lesen);
     Gitea/Forgejo `read:repository`, `write:repository`, `read:issue`. Token bleibt in Main, nie in Logs/Renderer.
- **Abfragen per API, nicht per CLI-Ausgabe:** GitHub GraphQL (PRs + Reviews + Checks in einer Abfrage),
  GitLab REST, Gitea REST. `net.fetch` (System-Zertifikate für self-hosted), ETags, Backoff bei Rate Limits.
- **Takt:** 2 Min. bei offener Sicht, 10 Min. im Hintergrund, sofort nach Push/Fetch; Cache in
  `userData/forge/`, offline „Stand vor 12 Min.“ statt Fehler.
- **Modell:** gemeinsames `PullRequest` (Nummer, Titel, Draft/Status, Quell-/Ziel-Branch, Autor, Zuständige,
  Reviewer mit Zustand, CI, Mergebarkeit, `updatedAt`, letztes Ereignis) + `ForgeStatus`
  (`ok | no-remote | unknown-host | auth-missing | rate-limited | offline | error`).
  Eigener IPC-Kanal (`forgeChanged` per Push von Main), nicht Teil von `GitOverview`.
- **Anbieter (entschieden):** GitHub (+ Enterprise), GitLab (+ self-hosted), Gitea/Forgejo. Bitbucket/Azure DevOps
  später über dieselbe Schnittstelle, wenn Bedarf da ist.

## Plan

### Phase 1 – Fundament

1. Polling und Fetch-Zeitplan nach Main; Neuladen ausgelöst durch Watcher (`.git/index`, `HEAD`, `refs`),
   Main schickt Änderungen. Polling nur als Rückfall.
2. `repo.ts` aufteilen (`workdirs.ts`, `read.ts`, `actions/…`), Fehler typisieren (offline/auth/timeout/git).

### Phase 2 – Übersicht (ohne Host)

3. Stränge statt getrennter Listen: Branch ↔ Arbeitsordner ↔ Tabs/Claude-Sessions mit Status als Text.
4. Lagezeile über alle Arbeitsordner der Gruppe + Fetch-Zeitpunkt; klickbar als Filter.
5. Konflikte aus `conflicts.ts` an Datei, Ordner und Strang (mit Session-Namen).
6. Klartext für ↑/↓ und Kopf, Branches mit „gemergt“ / „veraltet“, Tags & Releases eigener Abschnitt.
7. Rechte Seite im Leerlauf: Strang-Details statt leerer Fläche; Commit-Details mit Body, Dateien prominenter.

### Phase 3 – Pull/Merge Requests

0. **Einstellungen › Git-Hosts** (global, je Host – nicht je Projekt, weil mehrere Projekte denselben Host
   teilen): Liste der erkannten Hosts mit Status („verbunden als @philipp“, „Token fehlt“, „abgelaufen“, „nur
   öffentlich lesbar“), Token eintragen/ersetzen/entfernen, „Verbindung testen“.
   - GitHub: Token automatisch aus `gh`, falls angemeldet (Anzeige „über gh“).
   - GitLab: Token automatisch aus `glab`, sonst per Klick über SSH anlegen lassen
     (`ssh git@host personal_access_token …`, falls der Host es erlaubt), sonst von Hand.
   - Gitea/Forgejo: von Hand, mit Link auf die Token-Seite und Liste der nötigen Rechte.
   - Ablage verschlüsselt (`safeStorage`/Schlüsselbund), nur in Main.
   - In der Git-Sicht: fehlt ein Token, zeigt der PR-Bereich, was ohne geht (SSH-Refs / öffentlich) und
     „Token hinterlegen“ führt direkt in diese Einstellung.
1. `src/main/forge/` mit Erkennung, Auth, GitHub + GitLab + Gitea.
2. Abschnitt „Pull Requests“ (immer sichtbar): Klartext-Status („Wartet auf Review von X“,
   „Änderungen angefordert“, „CI fehlgeschlagen“, „Bereit zum Mergen“, „Konflikt“), Alter, Hinweis bei
   Stillstand > 3 Tage; eigene zuerst, dann Review-Anfragen, dann übrige.
3. PR-Badge an Strang/Branch, Timeline je PR (Push, Review, Kommentar, CI), seit letztem Blick neu markiert.
4. Aktionen: Im Browser öffnen, „PR erstellen“ als Link auf die Compare-Seite.
5. **Review-Modus je PR** (in derselben Sicht, rechte Seite):
   - „Zum Branch wechseln“ (im Hauptordner, wenn sauber) oder „als Worktree auschecken“ (Standard, stört keine
     laufende Session), optional mit Claude-Tab darin.
   - Geänderte Dateien gegen den Ziel-Branch (Merge-Base) in der DiffPane, Häkchen „gesehen“ je Datei,
     Fortschritt „4/12 Dateien angesehen“; neue Commits seit dem letzten Review hervorgehoben.
   - Vorhandene Review-Kommentare inline an den Zeilen (lesen), Gesamtkommentar schreiben.
   - Abschluss: **Approve** / **Änderungen anfordern** / Kommentieren – je ein Klick mit kurzer Bestätigung.
   - **Merge per Klick** mit Dialog: Methode (Merge/Squash/Rebase, nur was das Repo erlaubt), Ziel-Branch,
     CI-/Review-Stand, Konflikt-Hinweis, optional Branch löschen. Kein Admin-Override, kein Force.
6. **Schutz vor Claude:** PreToolUse-Hook (über `claude/hooks.ts`, wie der Gruppen-Hook) lehnt in stellwerk-Tabs
   `git push`, `gh pr merge|review --approve`, `glab mr merge|approve`, `tea pr merge` usw. ab, mit Hinweis
   „Push/Merge nur per Klick in stellwerk“. Grenze: Textprüfung, kein Sandkasten – Umwege über Skripte fängt sie
   nicht sicher ab.

### Phase 4 – Alltagsfunktionen

14. Hunk-/Zeilen-Staging in der DiffPane.
15. Stash (speichern, Liste, anwenden).
16. Pull bei auseinandergelaufenen Branches: Merge oder Rebase mit Vorschau (wie Merge-Dialog).
17. Amend und Nachricht ändern – nur ungepusht.
18. Branch gegen Ziel-Branch vergleichen (= lokale PR-Vorschau), Suche/Filter im Verlauf.
19. Aufräumen gemergter Branches (`branch -d`, nie `-D`, mit Dialog).

### Phase 5 – Projekt- und Release-Bezug

20. „Nicht released“: Commits seit letztem Tag/Release, Release-Kanäle (`develop-latest`) als Build erkennbar.
21. Ticket-Nummern (`#123`, `ABC-45`) in Commits/PRs als Links.
22. Zeit je Strang/PR aus der Zeiterfassung, im Report PR-Status mit Sprung in die Git-Sicht.

### Später / bewusst nicht

- Später: Frühwarnung Branch-gegen-Branch-Konflikte (`merge-tree` im Hintergrund), CI-Log an Claude geben,
  Bitbucket/Azure DevOps.
- Später: eigene Zeilen-Kommentare im Review schreiben.
- Nicht: eigener OAuth-Ablauf, Webhooks/lokaler Server, Parsen von CLI-Ausgaben, Rollen-Modi.

## Entschieden (14.12.2026)

- Mergen und Approven per Klick in stellwerk, mit Bestätigung; Review-Modus mit Branch-Wechsel/Worktree.
- Push/Merge/Approve nie automatisch und nie durch Claude – nur per Klick.
- Login: Token je Host in Einstellungen › Git-Hosts (aus `gh`/`glab` übernommen, GitLab per SSH erzeugbar,
  sonst von Hand); ohne Token so viel wie möglich lesen (SSH-PR-Refs, öffentliche Repos).
- Hosts: GitHub, GitLab (inkl. self-hosted), Gitea/Forgejo.
