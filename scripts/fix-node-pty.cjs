// pnpm entpackt node-ptys spawn-helper ohne Ausführrecht → "posix_spawnp failed".
const { chmodSync, existsSync, readdirSync } = require('node:fs')
const { dirname, join } = require('node:path')

const root = dirname(require.resolve('node-pty/package.json'))
const dirs = [
  join(root, 'build', 'Release'),
  ...['prebuilds'].flatMap((p) => {
    const dir = join(root, p)
    return existsSync(dir) ? readdirSync(dir).map((d) => join(dir, d)) : []
  }),
]
for (const dir of dirs) {
  const helper = join(dir, 'spawn-helper')
  if (existsSync(helper)) {
    chmodSync(helper, 0o755)
    console.log('chmod +x', helper)
  }
}
