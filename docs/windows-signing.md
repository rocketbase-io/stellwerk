# Signing stellwerk for Windows

The release workflow signs the Windows installer with Azure Artifact Signing. No certificate file and no client secret
is stored anywhere: the job proves to Azure that it runs in this repository, and Azure signs. As of 2026-12-27 the job
has not run yet. Statements marked **unverified** have only been checked against source code or a local build.

## What is set up

| Where                                  | What                                                                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Azure Artifact Signing                 | account `rocketbase`, region North Europe, endpoint `https://neu.codesigning.azure.net/`                                           |
| Certificate profile                    | `rocketbase-public` (Public Trust), identity validation completed; subject CN and O are `rocketbase.io software productions GmbH`  |
| Entra app registration                 | `stellwerk-signing`, role _Artifact Signing Certificate Profile Signer_ on the account, one federated credential, no client secret |
| Federated credential subject           | `repo:rocketbase-io@15094940/stellwerk@1484081755:environment:signing`                                                             |
| GitHub environment `signing` (secrets) | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`. These are identifiers; they grant nothing without the OIDC token.   |
| Repository variables                   | `WINDOWS_SIGN_ENDPOINT`, `WINDOWS_SIGN_ACCOUNT`, `WINDOWS_SIGN_PROFILE`                                                            |

Only `main` and `develop` may use the environment `signing`, so only runs from those branches can sign. The federated
credential names that environment in its subject; a job without it gets a token Azure refuses. The subject uses GitHub's
format with immutable owner and repository ids. Whether Azure accepts exactly this string for an environment job is
**unverified** until the first signed run.

## How the CI signs

The `windows` job in [`release.yml`](../.github/workflows/release.yml) does four things in order.

1. `azure/login@v3` exchanges the job's OIDC token for an Azure CLI session (`permissions: id-token: write`).
2. It installs the PowerShell module `ArtifactSigning` 0.1.8, the same module and version that
   `azure/artifact-signing-action@v2` uses.
3. electron-builder runs with `electron-builder.signed.yml`. For every `.exe` it calls
   [`scripts/sign-windows.mjs`](../scripts/sign-windows.mjs) (`win.signtoolOptions.sign`), which runs
   `Invoke-ArtifactSigning` with the Azure CLI credential and every other credential source switched off. Digest and
   timestamp are SHA-256, the timestamp server is `http://timestamp.acs.microsoft.com`.
4. `Get-AuthenticodeSignature` must report `Valid` and the company CN for `stellwerk.exe` and for the installer, and
   `app-update.yml` must contain the publisher name. Otherwise the job fails and nothing is published.

Signing happens inside the build because of the updates. electron-builder writes the installer's SHA-512 into
`latest.yml` right after it has signed the installer (`NsisTarget.js`: `signIf(installerPath)`, then the update info).
Signing afterwards with the GitHub action would change the file and leave `latest.yml` with the hash of the unsigned
one, which every installed app would then refuse.

electron-builder's own `win.azureSignOptions` was the other candidate. In 26.18 it no longer insists on a client
secret, but it installs the older module `TrustedSigning`, and it passes every extra option as a quoted string, so the
`Exclude…Credential` switches cannot be set. The script uses the module and the credential settings that already sign
another rocketbase app with the same account.

Signed are `stellwerk.exe`, the two helper programs node-pty ships (`winpty-agent.exe`, `OpenConsole.exe`), the
uninstaller and the installer: `WinPackager.shouldSignFile` picks every file ending in `.exe`. DLLs and `.node` files
stay as they are.

**Trial run.** _Actions › Release › Run workflow_ with “Nur Linux und Windows bauen” builds the installer from any
branch, without the environment and without signing (`-c.win.signExecutable=false`). The artifact
`release-windows-x64` is for testing the app on a Windows machine. SmartScreen warns about it in full.

## Checking a signature

```powershell
Get-AuthenticodeSignature .\stellwerk-windows-x64.exe | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
```

`Status` must be `Valid` and the subject must start with `CN=rocketbase.io software productions GmbH`. This is the
cmdlet electron-updater calls before it installs an update. With the Windows SDK, `signtool verify /pa /v <file>`
shows the chain up to Microsoft's root and the timestamp; `/pa` selects the policy for downloaded programs. In
Explorer the same is under _Properties › Digital Signatures_.

## What users see

A signed installer is new to SmartScreen all the same. For the first downloads Windows reports an unrecognized app and
names the publisher, rocketbase.io software productions GmbH; the user clicks through. Microsoft gives no threshold
for when the warning stops: “it can take several weeks and hundreds of clean installs from a wide audience”
([Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)). Later
versions signed with the same identity benefit from its reputation. Every `develop-latest` build is a new file and
starts over for its hash, and on Windows 11 Smart App Control can block a signed file without reputation entirely.

The installer is per user (`%LOCALAPPDATA%\Programs\stellwerk`) and needs no administrator rights, for the first
install and for updates alike. `stellwerk-windows-x64.exe /S` installs silently.

## Updates and the publisher name

electron-updater (`windowsExecutableCodeSignatureVerifier.js`, 6.8) checks every downloaded installer before it runs
it. It reads `publisherName` from the **installed** app's `resources/app-update.yml`, runs `Get-AuthenticodeSignature`
on the download, requires `Valid`, and compares the signer's subject with the name. A value in DN form has to match in
every attribute it lists; a bare name is compared with the CN and logs a warning. Without a match the update is
refused with “Sign verification failed, installer signed with incorrect certificate”.

`electron-builder.signed.yml` sets `win.signtoolOptions.publisherName` to `CN=rocketbase.io software productions GmbH`.
That compares the CN and nothing else, so the daily renewal of Azure's certificates and a new city in the subject are
harmless. The value has to equal the certificate's CN character for character, and the job's signature check compares
against the same string.

The check runs in the old version against the name the old version knows. If the CN ever changes, through a new legal
name or another certificate provider, every installed copy refuses the update and users have to download the installer
by hand. Plan such a change one release ahead: release N, still signed the old way, lists both names under
`publisherName`; once most installations run N, release N+1 is signed with the new identity.

## Renewal

Nothing in GitHub expires, because there is no secret. Azure issues the signing certificates itself, valid for three
days and renewed daily, which is why every signature carries a timestamp. Three things can still stop signing:

- The identity validation runs out. Microsoft sends reminders from 60 days before; the date is in the Azure portal
  under the signing account › _Identity validations_. Deleting a completed validation stops certificate renewal.
- The subscription behind the account is disabled or unpaid.
- The repository moves to another owner. The federated credential's subject contains the owner's id; add a credential
  with the new subject to `stellwerk-signing`.

A failed login shows up in the step “Azure-Anmeldung”: the error `AADSTS700213` quotes the subject GitHub actually
sent, which is the value the federated credential must carry. A refused signature shows up in “Installer bauen und
signieren” with status 403; then the role assignment or the profile name in the variables is wrong.
