# Signing stellwerk for Windows

Status on 2026-12-26: research and a plan. Nothing here exists yet, no account has been created, and the job at the end
has never run. Every price, deadline and requirement links to its source. Anything marked **unverified** has no
primary source behind it, or the sources contradict each other.

What gets signed: the NSIS installer `stellwerk-<version>-win-x64.exe`, the uninstaller inside it, `stellwerk.exe`,
and every other `.exe` in the app, including those node-pty ships in `app.asar.unpacked`. electron-builder 26.18
decides this in `WinPackager.shouldSignFile`: anything ending in `.exe` unless `win.signExts` says otherwise. A build
therefore needs about five to ten signatures. That is an estimate from the code, not a measured count.

## Why sign at all

An unsigned installer gets the full SmartScreen warning “Windows protected your PC”, and the user has to choose “Run
anyway”. Company policy can remove that button entirely. A signed installer still gets a warning at first, but it
names the publisher, and reputation can carry over from one version to the next as long as the signing identity
stays the same. Unsigned files start from zero with every release.
([Microsoft Learn: SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation), updated 2026-08-17)

The second reason is updates. electron-updater only installs an update on Windows if the new installer is signed by
the publisher named in the installed app's `app-update.yml` (see [Updates and the publisher name](#updates-and-the-publisher-name)).

## 1. Options

### Rules that apply to every certificate

- Since 2023-06-01 the private key of a publicly trusted code signing certificate has to be generated and stored in a
  hardware crypto module: a USB token, an HSM, or a cloud HSM. A `.pfx` file that we keep as a GitHub secret is no
  longer possible. ([CA/B Forum Code Signing Baseline Requirements 3.12](https://cabforum.org/uploads/2026/CA-Browser-Forum-CSCBR-3.12.0.pdf), section 6.2.7.4)
- Certificates issued since 2026-03-01 are valid for at most 460 days, down from 39 months.
  ([Ballot CSC-31](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction); CSBR 3.12, section 6.3.2)
  Multi-year offers from CAs are therefore subscriptions with yearly reissues.
- For an OV certificate the CA verifies the company through a government source (for us, the Handelsregister),
  checks the address and confirms the requester's authority. If the company was formed less than three years before
  the request, the CA also has to verify the requester personally. A young company is not excluded; it only goes
  through an extra step. (CSBR 3.12, section 3.2.2.1)
- EV adds an operational-existence check. One of the accepted proofs is three years of existence in the register; a
  current listing in a commercial or tax database, or a bank account confirmed by the bank, also counts. (CSBR 3.12,
  section 3.2.2.2.5)

### EV no longer helps with SmartScreen

Microsoft writes: “EV certificates no longer bypass SmartScreen. […] Paying a premium for EV solely to avoid
SmartScreen warnings is no longer justified.” OV and EV both start with a warning that names the publisher.
([Microsoft Learn: SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation))
The electron-builder docs say the same and add that both grades work with auto-update.
([electron.build: Windows code signing](https://www.electron.build/docs/features/code-signing/code-signing-win))
EV is out of the running for us.

### Comparison

| Route                                                    | Cost                                                                                                                                                                                                                                                         | Identity validation                                                                                                                                    | Fit for a German GmbH                                                                                                                                              | SmartScreen                                                                                                                                                              | Works from GitHub Actions                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Azure Artifact Signing (formerly Trusted Signing), Basic | $9.99 per month for 5,000 signatures, then $0.005 each ([Azure product page](https://azure.microsoft.com/en-us/products/artifact-signing)); billed in full for the month, not pro rata ([FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)) | 1 to 30 business days, longer if Microsoft asks for more documents ([Quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)) | Public Trust is open to organizations in the EU ([Quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)); three-year history: see below | Like OV: warning that names the publisher until reputation builds up ([Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)) | Yes, built into electron-builder 26 as `win.azureSignOptions`                                                                     |
| SSL.com OV + eSigner cloud signing                       | $129 for one year of OV ([SSL.com OV](https://www.ssl.com/products/software-integrity/code-signing/ov/)) plus eSigner from $15 per month for 240 signatures ([eSigner](https://www.ssl.com/products/software-integrity/signing-service/))                    | **unverified**; SSL.com sells expedited validation for $599 extra                                                                                      | OV rules above                                                                                                                                                     | Warning with publisher name                                                                                                                                              | Yes, CodeSignTool with a TOTP secret ([SSL.com guide](https://ssl.com/how-to/cloud-code-signing-integration-with-github-actions)) |
| Certum Standard (OV), SimplySign cloud                   | from €209 ([Certum shop](https://shop.certum.eu/code-signing.html))                                                                                                                                                                                          | **unverified**                                                                                                                                         | OV rules above                                                                                                                                                     | Warning with publisher name                                                                                                                                              | **Unverified**: SimplySign is usually unlocked with a one-time code from a phone app, so unattended CI signing is unclear         |
| DigiCert OV with KeyLocker                               | the page shows “starting at $44 / month / certificate” in a yearly subscription without saying which grade or whether KeyLocker is included ([DigiCert](https://www.digicert.com/signing/code-signing-certificates)), so **unverified**                      | **unverified**                                                                                                                                         | OV rules above                                                                                                                                                     | Warning with publisher name                                                                                                                                              | KeyLocker is meant for CI (**unverified** for electron-builder 26)                                                                |
| Sectigo OV                                               | “starts at $536.25 per year” with the five-year option; no separate OV, EV or HSM prices ([Sectigo](https://www.sectigo.com/ssl-certificates-tls/code-signing))                                                                                              | **unverified**                                                                                                                                         | OV rules above                                                                                                                                                     | Warning with publisher name                                                                                                                                              | Through a token or a reseller's cloud HSM, **unverified**                                                                         |
| EV from any of the above                                 | Certum EV cloud from €379 ([Certum shop](https://shop.certum.eu/code-signing.html))                                                                                                                                                                          | longer than OV                                                                                                                                         | operational-existence check (CSBR 3.2.2.2.5)                                                                                                                       | **no advantage over OV**                                                                                                                                                 | as above                                                                                                                          |
| SignPath Foundation                                      | free for open source ([signpath.org](https://signpath.org/))                                                                                                                                                                                                 | SignPath reviews the project, not the company                                                                                                          | The certificate belongs to **SignPath Foundation**, which is shown as the publisher, not rocketbase ([terms](https://signpath.org/terms))                          | Reputation builds for “SignPath Foundation” (**unverified** how it behaves in practice)                                                                                  | Yes, SignPath has its own CI integration                                                                                          |

Notes on the rows:

**Azure Artifact Signing.** The service went GA in January 2026 under its new name
([Microsoft Tech Community, 2026-01](https://techcommunity.microsoft.com/blog/microsoft-security-blog/simplifying-code-signing-for-windows-apps-artifact-signing-ga/4482789)).
It needs a paid Azure subscription; free, trial and sponsored subscriptions are refused
([FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)). The certificates live in Microsoft's HSMs,
are renewed daily and are valid for three days, so every signature must carry a timestamp
([signing integrations](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)).
electron-builder timestamps with `http://timestamp.acs.microsoft.com` by default. The subject is always the validated
legal name: no custom CN or O ([FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)). Artifact Signing
issues no EV certificates and has no plans to (same FAQ).

The three-year question is open. In April 2025 Microsoft limited new onboarding to organizations in the US and Canada
with at least three years of verifiable history (quoted in
[this Q&A answer](https://learn.microsoft.com/en-us/answers/questions/5532414/trusted-signing-identity-verification-failed-provi);
the original Tech Community post did not load during this research). Answers on Microsoft Q&A repeat the three-year rule, but they come
from volunteer moderators and community members, not from Microsoft staff
([2025-08](https://learn.microsoft.com/en-us/answers/questions/5532414/trusted-signing-identity-verification-failed-provi),
[2024-10, German subsidiary](https://learn.microsoft.com/en-us/answers/questions/2110155/need-help-with-identity-validation-for-azure-trust)).
The current quickstart (updated 2026-11-20) lists the EU as eligible and does not mention a minimum age; neither does
the FAQ of the same date. Whether Microsoft still rejects companies younger than three years is **unverified**. The
CA/B Forum rule above only requires an extra identity check for them, so a hard refusal would be Microsoft's own policy.

**SignPath Foundation.** The conditions (the terms page is marked as a draft): OSI license without commercial dual
licensing, no proprietary components, binaries built automatically from the repository, a manual approval for every
release, MFA for everyone on the signing team, and a privacy policy for every connection to a server the user did not
choose themselves. That policy must be shown during installation, and the connection must be possible to turn off
([terms](https://signpath.org/terms)). stellwerk is MIT-licensed and its sync service is in the repository, so it
might qualify. But the update check against GitHub runs on its own, the installer would have to show the privacy
text, and Windows would show “SignPath Foundation” as the publisher instead of the GmbH. The terms say nothing about
projects run by a company (**unverified** whether that is allowed).

### Recommendation

**Azure Artifact Signing, Basic tier.** It is the cheapest route with the GmbH as publisher (about $120 a year), the key
never leaves Microsoft's HSMs, and electron-builder 26 supports it directly without a token, a VM or a custom sign
script. Daily certificate renewal means no yearly reissue under the 460-day rule. Microsoft recommends it for apps
outside the Store ([Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).

The risk is identity validation: up to 30 business days, three attempts at most for extra documents, and the unclear
three-year rule. If validation fails, the SSL.com OV route below takes over with the same publisher name, so builds
and updates stay compatible.

## 2. Setting up Artifact Signing

### 2.1 Azure subscription and account

1. Sign in to the [Azure portal](https://portal.azure.com/) with an account in the company's Entra tenant. Create a
   pay-as-you-go subscription if there is none.
2. Register the resource provider: Subscriptions › (subscription) › Resource providers › `Microsoft.CodeSigning` ›
   Register ([Quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)).
3. Create the account: search for “Artifact Signing Accounts” › Create. Resource group e.g. `rg-signing`, account name e.g.
   `rocketbasesigning` (3 to 24 alphanumeric characters, globally unique), region **West Europe** (endpoint
   `https://weu.codesigning.azure.net`), pricing **Basic**. Germany has no region of its own; North Europe, West Europe,
   Poland Central and Switzerland North are the European options (same page).
4. Give yourself the role **Artifact Signing Identity Verifier** on the account (Access control (IAM) › Add role
   assignment). Without it the “New identity” button stays grey. The role requires Reader on the subscription
   ([roles](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)).

### 2.2 Identity validation

Account › Identity validations › Organization › New identity › **Public**. The fields
([Quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)):

| Field                  | Value for us                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Organization Name      | exactly as in the Handelsregister: `rocketbase.io software productions GmbH` (check spelling and capitals against the extract)                                                                                                                                                                                                 |
| Website url            | `https://rocketbase.io`                                                                                                                                                                                                                                                                                                        |
| Primary Email          | a person's mailbox on `@rocketbase.io`, **not** `info@` (shared mailboxes and distribution lists are refused); links in it expire after seven days                                                                                                                                                                             |
| Secondary Email        | a different address on the same domain; distribution lists allowed, so `info@rocketbase.io` works                                                                                                                                                                                                                              |
| Business Identifier    | **unverified** what Microsoft expects for a German GmbH. The most likely value is the register number with its court, e.g. `HRB 12345, Amtsgericht …`, because the CA/B Forum asks for “a specific Registration Identifier assigned to the Applicant by a government agency” (CSBR 3.2.2.1). The USt-IdNr. is the alternative. |
| Seller ID              | empty (Microsoft Store only)                                                                                                                                                                                                                                                                                                   |
| Address                | registered address from the Handelsregister                                                                                                                                                                                                                                                                                    |
| First Name / Last Name | the person who does the personal verification, exactly as on their ID card                                                                                                                                                                                                                                                     |

After “Create” the status is _In Progress_, then _Action Required_: the named person verifies themselves with an ID
document through AU10TIX and the Microsoft Authenticator app (Verified ID with Face Check). Microsoft may then ask
for documents. These must be no older than 12 months and must name the company and address exactly as in the
request; Microsoft names business registration, articles of incorporation and domain registration or domain invoice
(same page). For us that means:

- a current Handelsregister extract (“aktueller Abdruck”) from handelsregister.de, as PDF;
- the latest invoice or registration confirmation for `rocketbase.io`, showing the GmbH as owner;
- optionally the Gesellschaftsvertrag.

An English translation is not mentioned anywhere (**unverified** whether German documents are accepted as they are).
Documents can be uploaded three times; after that the validation fails for good, and Microsoft advises deleting the
account so it stops billing ([FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)). Requests cannot be
expedited, and a second request for the same entity does not help (same FAQ). Details cannot be changed afterwards:
a new request is the only way, and deleting a completed one stops certificate renewal (same FAQ). Microsoft sends
reminders from 60 days before the validation expires (same FAQ); how long it is valid is **unverified**.

### 2.3 Certificate profile

Account › Certificate profiles › Create › **Public Trust**. Name e.g. `stellwerk` (5 to 100 characters). Under
“Verified CN and O” select the completed validation. Leave street address and postal code off; the preview shows the
subject. Write the exact subject down, it is needed for `publisherName`.

The certificate subject is expected to look like
`CN=rocketbase.io software productions GmbH, O=rocketbase.io software productions GmbH, L=…, S=…, C=DE`
(**unverified** until the preview shows it).

### 2.4 App registration for CI

1. Entra ID › App registrations › New registration, name `stellwerk-release-signing`, single tenant.
2. Certificates & secrets › New client secret. Copy the _value_ (not the secret ID) and note the expiry date.
3. On the certificate profile (or the account): Access control (IAM) › Add role assignment ›
   **Artifact Signing Certificate Profile Signer** › the app registration
   ([roles](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)). The narrowest scope,
   just this profile, is possible with:

   ```sh
   az role assignment create --assignee <object id of the service principal> \
     --role "Artifact Signing Certificate Profile Signer" \
     --scope "/subscriptions/<sub>/resourceGroups/rg-signing/providers/Microsoft.CodeSigning/codeSigningAccounts/rocketbasesigning/certificateProfiles/stellwerk"
   ```

GitHub OIDC (a federated credential instead of a secret) would avoid the expiring secret. electron-builder lists
`AZURE_FEDERATED_TOKEN_FILE` for it in its current docs
([electron.build](https://www.electron.build/docs/features/code-signing/code-signing-win)), but those docs describe
v27. Whether the `TrustedSigning` PowerShell module that 26.18 uses picks it up is **unverified**; start with the secret.

### 2.5 Secrets in the `signing` environment

GitHub › Settings › Environments › `signing` › Environment secrets. Like the macOS secrets, only `main` and `develop`
can read them.

| Secret                | Value                                                              |
| --------------------- | ------------------------------------------------------------------ |
| `AZURE_TENANT_ID`     | Directory (tenant) ID                                              |
| `AZURE_CLIENT_ID`     | Application (client) ID of the app registration, not the object ID |
| `AZURE_CLIENT_SECRET` | value of the client secret                                         |

Endpoint, account and profile names are not secret and go into `electron-builder.signed.yml`.

### 2.6 `electron-builder.signed.yml`

electron-builder 26.18 reads Azure settings from `win.azureSignOptions`. Required fields: `publisherName`,
`endpoint`, `certificateProfileName`, `codeSigningAccountName` (`scheme.json` of app-builder-lib 26.18).
`azureSignOptions` and `signtoolOptions` exclude each other. Version 27 moves this to `win.sign` with
`type: azure`; the current electron.build page already shows the new form
([electron.build](https://www.electron.build/docs/features/code-signing/code-signing-win)).

Add to `electron-builder.signed.yml`:

```yaml
win:
  # Azure Artifact Signing (docs/windows-signing.md). Logs in with AZURE_TENANT_ID, AZURE_CLIENT_ID and
  # AZURE_CLIENT_SECRET from the environment „signing“. Local builds (electron-builder.yml) stay unsigned.
  azureSignOptions:
    # Goes into app-update.yml; electron-updater checks every update against it. Only CN is compared, so the city or
    # state in the subject may change. Never change this without reading „Updates and the publisher name“.
    publisherName: 'CN=rocketbase.io software productions GmbH'
    endpoint: https://weu.codesigning.azure.net
    codeSigningAccountName: rocketbasesigning
    certificateProfileName: stellwerk
  # Stops the build instead of publishing an unsigned installer.
  forceCodeSigning: true
nsis:
  # Fixed name pattern like dmg and AppImage; latest.yml points to this file.
  artifactName: stellwerk-${version}-win-${arch}.${ext}
```

What 26.18 does with this (read from `windowsSignAzureManager.js`): it installs the PowerShell module
`TrustedSigning` (≥ 0.5.0) from the PowerShell Gallery and calls `Invoke-TrustedSigning` for every file. That needs
PowerShell on Windows, so the job runs on a Windows runner. The module is still at 0.5.8 from 2025-07-11 without a
deprecation note ([PowerShell Gallery](https://www.powershellgallery.com/packages/TrustedSigning/)). Microsoft's
product page asks existing customers to update “references to Trusted Signing in the client tools”
([Azure](https://azure.microsoft.com/en-us/products/artifact-signing)); whether the old module keeps working is
**unverified**, so the first real build is the test.

### 2.7 The `windows` job in `release.yml`

Same pattern as `mac` and `linux`: `needs: version`, values from `needs.version.outputs`, upload as
`release-windows-x64`. Steps run in Git Bash (`shell: bash`) so the rename step reads like the other jobs; the
signature check runs in PowerShell.

```yaml
windows:
  name: Windows (x64)
  needs: version
  runs-on: windows-2025
  environment: signing
  env:
    VERSION: ${{ needs.version.outputs.version }}
    CHANNEL: ${{ needs.version.outputs.channel }}
  defaults:
    run:
      shell: bash
  steps:
    - uses: actions/checkout@v7

    - uses: pnpm/action-setup@v6
      with:
        version: 11

    - uses: actions/setup-node@v7
      with:
        node-version: 24
        cache: pnpm

    # Mit Install-Skripten: node-pty wird hier für Electron unter Windows gebaut.
    - name: Abhängigkeiten
      run: pnpm install --frozen-lockfile

    # Geprüft wird im macOS-Job; hier nur die Tests, die unter Windows anders laufen.
    - name: Tests
      run: pnpm test

    - name: Signier-Daten
      env:
        AZURE_TENANT_ID: ${{ secrets.AZURE_TENANT_ID }}
        AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}
        AZURE_CLIENT_SECRET: ${{ secrets.AZURE_CLIENT_SECRET }}
      run: |
        for name in AZURE_TENANT_ID AZURE_CLIENT_ID AZURE_CLIENT_SECRET; do
          if [ -z "${!name}" ]; then
            echo "::error::Secret $name fehlt (Environment signing)"; exit 1
          fi
        done

    - name: Installer bauen und signieren
      env:
        AZURE_TENANT_ID: ${{ secrets.AZURE_TENANT_ID }}
        AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}
        AZURE_CLIENT_SECRET: ${{ secrets.AZURE_CLIENT_SECRET }}
      run: |
        pnpm exec electron-vite build
        pnpm build:plugins
        # Bricht ab, wenn einem Paket in der App der Lizenztext fehlt oder seine Lizenz nicht freigegeben ist.
        pnpm build:licenses
        pnpm exec electron-builder --win --x64 --publish never \
          --config electron-builder.signed.yml \
          -c.extraMetadata.version="$VERSION"

    - name: Signatur prüfen
      shell: pwsh
      run: |
        $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
          Sort-Object FullName -Descending | Select-Object -First 1
        $files = @("dist\win-unpacked\stellwerk.exe", "dist\stellwerk-$env:VERSION-win-x64.exe")
        foreach ($f in $files) {
          & $signtool.FullName verify /pa /v $f
          if ($LASTEXITCODE -ne 0) { throw "signtool verify: $f" }
          $s = Get-AuthenticodeSignature -LiteralPath $f
          if ($s.Status -ne 'Valid') { throw "$f`: $($s.Status) $($s.StatusMessage)" }
          if ($s.SignerCertificate.Subject -notmatch '^CN=rocketbase\.io software productions GmbH(,|$)') {
            throw "$f`: falscher Herausgeber $($s.SignerCertificate.Subject)"
          }
          # Azure-Zertifikate gelten drei Tage: ohne Zeitstempel wäre die Signatur danach ungültig.
          if ($null -eq $s.TimeStamperCertificate) { throw "$f`: kein Zeitstempel" }
          Write-Host "$f`: $($s.SignerCertificate.Subject)"
        }
        # Ohne publisherName prüft electron-updater keine Signatur.
        if (-not (Select-String -Path dist\win-unpacked\resources\app-update.yml -Pattern '^publisherName:' -Quiet)) {
          throw 'publisherName fehlt in app-update.yml'
        }

    - name: Dateien benennen
      run: |
        v=$VERSION
        mkdir -p upload
        exe="dist/stellwerk-$v-win-x64.exe"
        if [ "$CHANNEL" = "develop" ]; then
          cp "$exe" upload/stellwerk-develop-windows-x64.exe
        else
          cp "$exe" upload/stellwerk-windows-x64.exe
        fi
        # Für die Updates: der Installer unter dem Namen, den latest.yml nennt, mit Prüfsummen der Blöcke.
        cp "$exe" "$exe.blockmap" dist/latest.yml upload/
        grep -q "stellwerk-$v-win-x64.exe" upload/latest.yml
        ls -la upload

    - uses: actions/upload-artifact@v7
      with:
        name: release-windows-x64
        path: upload/*
        retention-days: 30
```

In the `release` job:

```yaml
release:
  name: Veröffentlichen
  needs: [version, mac, linux, windows]
```

and add `*.exe` to the checksums: `sha256sum *.dmg *.zip *.AppImage *.deb *.exe > SHA256SUMS.txt`. Also extend the
header comment of `release.yml` with the two new fixed links
(`releases/latest/download/stellwerk-windows-x64.exe`,
`releases/download/develop-latest/stellwerk-develop-windows-x64.exe`), `latest.yml`, and the three Azure secrets.

Two things the job relies on but nobody has tried:

- `pnpm test` and `pnpm build:licenses` have never run on Windows.
- node-pty has to build or find a prebuild for Electron 45 on Windows. The `mac` and `linux` sections exclude
  `node_modules/node-pty/prebuilds/win32-*`; `win` needs the opposite filter (only `win32-x64` or `build/Release`).

### 2.8 Checking a signature by hand

On any Windows machine with the Windows SDK:

```powershell
signtool verify /pa /v .\stellwerk-windows-x64.exe
```

`/pa` uses the Authenticode policy that applies to downloaded programs; without it signtool checks against the
driver policy and fails. The output should show the chain up to a Microsoft root (“Microsoft ID Verified Code Signing
PCA 2021”, per the [FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)) and a timestamp.

Without the SDK:

```powershell
Get-AuthenticodeSignature .\stellwerk-windows-x64.exe | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
```

`Status` must be `Valid`. This is the same cmdlet electron-updater calls before it installs an update.

In Explorer: right-click › Properties › Digital Signatures shows the name and the timestamp.

### 2.9 What users see in the first weeks

Even when signed, a new installer has no reputation yet. Microsoft describes the sequence like this
([Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)):

1. First downloads: SmartScreen reports the app as unrecognized. The dialog names the publisher, here
   rocketbase.io software productions GmbH. The user has to click through (on Windows usually “More info” › “Run
   anyway”; the exact button labels are not on the Microsoft page and are **unverified**).
2. With more downloads the warning disappears once the file hash has enough download history. “There is no exact
   threshold, but it can take several weeks and hundreds of clean installs from a wide audience.” There is no way to
   submit a file for consumer reputation review.
3. New versions signed with the same identity can benefit from the certificate's reputation.

Each develop-latest build is a new file and starts again at step 1 for its hash. On Windows 11, Smart App Control can
block signed files without reputation entirely (same page). The download page and the release notes should say that
a SmartScreen prompt is expected for now and that the publisher has to read “rocketbase.io software productions GmbH”.

## Updates and the publisher name

electron-updater 6.8 (`NsisUpdater.verifySignature`) checks every downloaded installer before running it:

1. It reads `publisherName` from the **installed** app's `resources/app-update.yml`. That file is written at build
   time; electron-builder fills it from `win.azureSignOptions.publisherName`, unless `publish.publisherName` is set
   (`PublishManager.js`, 26.18). `setFeedURL` in `src/main/update/driver.ts` changes only the download address, not
   this value.
2. It runs `Get-AuthenticodeSignature` on the download. The status has to be `Valid`.
3. It compares the signer's subject with each name in the list. A value in DN form (`CN=…`) has to match in every
   attribute listed; a bare name is compared with the CN only and logs a warning.
4. If nothing matches, the update is refused with “Sign verification failed, installer signed with incorrect
   certificate”.

If `publisherName` is missing, nothing is checked. `win.verifyUpdateCodeSignature: false` switches the check off;
leave it on.

`CN=rocketbase.io software productions GmbH` compares only the CN, so the daily renewal of Azure certificates and a
change of city or state in the subject are harmless. The same goes for a switch to an OV certificate from a CA, as
long as its CN carries the same legal name.

The check runs in the old version, against the name the old version knows. If the CN changes, every installed copy
refuses the update. That happens with a new legal name, a move to SignPath (“SignPath Foundation”), or a typo in the
first release. Users then have to download the new installer by hand. Plan such a switch one release ahead:

1. Release N, still signed the old way, ships both names in `app-update.yml`. `publish.publisherName` takes a list
   and wins over the value from `azureSignOptions`. Set it only for Windows so the mac and Linux builds stay as they are:

   ```yaml
   win:
     publish:
       provider: generic
       url: https://github.com/rocketbase-io/stellwerk/releases/latest/download
       publisherName:
         - 'CN=rocketbase.io software productions GmbH'
         - 'CN=New Name GmbH'
   ```

2. Wait until most installations have updated to N.
3. Release N+1 is signed with the new identity.

SmartScreen reputation is tied to the signing identity as well: “changing your signing certificate affects the
publisher trust signal” ([Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).
How much reputation survives a switch between Azure and a CA certificate with the same name is **unverified**.

The Windows update path is still switched off: `createDriver()` in `src/main/update/driver.ts` returns `null` for
everything except macOS and the AppImage. It needs a `win32` branch before any of this takes effect.

## 3. Fallback: OV certificate from SSL.com with eSigner

If Microsoft rejects the GmbH (for example because of the three-year rule), buy an OV certificate from SSL.com and
sign in the cloud with eSigner:

1. Order “OV Code Signing” for one year, $129 ([SSL.com](https://www.ssl.com/products/software-integrity/code-signing/ov/)),
   key storage eSigner, plus an eSigner subscription. Tier 1 costs $15 a month for 240 signatures
   ([eSigner](https://www.ssl.com/products/software-integrity/signing-service/)). With about ten signatures per build
   that is enough for some 20 builds a month; count before choosing.
2. Validation: Handelsregister extract and proof of address. If the GmbH is younger than three years, the CA also
   verifies the requester personally (CSBR 3.2.2.1). How long SSL.com takes is **unverified**.
3. In the eSigner setup copy the TOTP secret shown next to the QR code
   ([SSL.com automation guide](https://ssl.com/how-to/automate-esigner-ev-code-signing/)). Secrets in `signing`:
   `ES_USERNAME`, `ES_PASSWORD`, `ES_CREDENTIAL_ID`, `ES_TOTP_SECRET`.
4. electron-builder 26 has no eSigner integration. Use `win.signtoolOptions.sign` with a small script that calls
   SSL.com's CodeSignTool for each file, and set `win.signtoolOptions.publisherName` to the same
   `CN=rocketbase.io software productions GmbH`. Updates stay compatible because the CN is the same.
5. The certificate is valid for at most 460 days and has to be reissued every year.

Certum is cheaper (from €209 in the cloud), but whether SimplySign can sign without someone typing a code from the phone
app is **unverified**. Check that first if price matters more.

## Open questions

- When was rocketbase.io software productions GmbH entered in the Handelsregister? Under three years would make
  Azure validation risky (if Microsoft's rule still holds) and adds a personal check at every CA.
- Is the legal name in the register spelled exactly `rocketbase.io software productions GmbH`? `publisherName`, the
  checks in the job and every existing installation depend on it.
- Does Microsoft still reject organizations younger than three years? Ask Azure Support or Microsoft Q&A (tag
  `artifact-signing`) before paying for the subscription.
- Which value does Microsoft expect as Business Identifier for a German GmbH: HRB number with court, or USt-IdNr.?
- Are German documents (Handelsregister extract) accepted without translation?
- Who is the person in the personal verification, and does that person have a mailbox of their own on
  `@rocketbase.io` that accepts external links?
- Does the company already have an Entra tenant and a paid Azure subscription, and who pays for it?
- Does the `TrustedSigning` PowerShell module that electron-builder 26.18 installs still work after the rename, or does
  the switch to electron-builder 27 have to come first?
- Do `pnpm test`, `pnpm build:licenses` and node-pty work on `windows-2025`? Worth a test run of the job on
  `feat/windows` without signing (the branch cannot read the `signing` environment, so `forceCodeSigning` has to be
  off for that run).
- When the client secret expires, who renews it? Or switch to OIDC once it is clear that 26.18 supports it.
- Does the website need its own note about SmartScreen next to the Windows download?
