// Signiert eine Datei für Windows mit Azure Artifact Signing. electron-builder ruft `sign` für jede .exe auf
// (`win.signtoolOptions.sign` in electron-builder.signed.yml), also während des Baus: der Installer ist signiert,
// bevor latest.yml seine Prüfsumme bekommt.
//
// Angemeldet ist der Lauf über `azure/login` (OIDC, ohne gespeichertes Secret); hier gilt deshalb nur die
// Anmeldung der Azure CLI. Das PowerShell-Modul ArtifactSigning installiert release.yml vorher.
import { execFile } from 'node:child_process'

/** Variablen des Repos, release.yml reicht sie durch. */
const REQUIRED = ['WINDOWS_SIGN_ENDPOINT', 'WINDOWS_SIGN_ACCOUNT', 'WINDOWS_SIGN_PROFILE']

// Werte kommen aus der Umgebung statt aus der Befehlszeile: so muss nichts für PowerShell gequotet werden.
const COMMAND = `
$ErrorActionPreference = 'Stop'
$params = @{
  Endpoint = $env:WINDOWS_SIGN_ENDPOINT
  CodeSigningAccountName = $env:WINDOWS_SIGN_ACCOUNT
  CertificateProfileName = $env:WINDOWS_SIGN_PROFILE
  Files = $env:STELLWERK_SIGN_FILE
  FileDigest = 'SHA256'
  TimestampRfc3161 = 'http://timestamp.acs.microsoft.com'
  TimestampDigest = 'SHA256'
  ExcludeEnvironmentCredential = $true
  ExcludeWorkloadIdentityCredential = $true
  ExcludeManagedIdentityCredential = $true
  ExcludeSharedTokenCacheCredential = $true
  ExcludeVisualStudioCredential = $true
  ExcludeVisualStudioCodeCredential = $true
  ExcludeAzureCliCredential = $false
  ExcludeAzurePowerShellCredential = $true
  ExcludeAzureDeveloperCliCredential = $true
  ExcludeInteractiveBrowserCredential = $true
}
Invoke-ArtifactSigning @params
`

/** Fehlende Einstellungen als Text, sonst null. */
export function missing(env) {
  const names = REQUIRED.filter((name) => !env[name])
  return names.length
    ? `Windows-Signatur: ${names.join(', ')} fehlt (Variablen des Repos, siehe docs/windows-signing.md)`
    : null
}

/** @param {{ path: string }} config Aufruf von electron-builder: `path` ist die zu signierende Datei. */
export async function sign(config) {
  const problem = missing(process.env)
  if (problem) throw new Error(problem)
  await new Promise((resolve, reject) => {
    execFile(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-Command', COMMAND],
      { env: { ...process.env, STELLWERK_SIGN_FILE: config.path }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (stdout) console.log(stdout.trimEnd())
        if (error) reject(new Error(`Signieren von ${config.path} gescheitert: ${stderr || error.message}`))
        else resolve()
      },
    )
  })
}
