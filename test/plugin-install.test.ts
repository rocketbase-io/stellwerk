import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tar from 'tar'
import { describe, expect, it } from 'vitest'
import { ASSET, download, parseRepo, unpack } from '../src/main/plugins/install'

const tmp = (): string => mkdtempSync(join(tmpdir(), 'stw-install-'))
const NAME = 'stellwerk.plugin.json'

/** Archiv mit beliebigen Pfaden (auch bösartigen, die `tar.c` nie schreiben würde). */
function rawTar(entries: { path: string; type?: string; link?: string; data?: string }[]): Buffer {
  const blocks: Buffer[] = []
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '')
    const h = Buffer.alloc(512)
    h.write(e.path, 0, 100)
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h.write(e.type ?? '0', 156)
    h.write(e.link ?? '', 157, 100)
    h.write('ustar\x0000', 257)
    const sum = h.reduce((a, b) => a + b, 0)
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}

describe('Plugins installieren', () => {
  it('versteht owner/repo und Adressen', () => {
    expect(parseRepo(' acme/stellwerk-jira ')).toBe('acme/stellwerk-jira')
    expect(parseRepo('https://github.com/acme/x.git')).toBe('acme/x')
    for (const bad of ['acme', 'a/b/c', 'https://evil.de/a/b', 'a/..', '../a', 'a/b?x=1'])
      expect(parseRepo(bad), bad).toBeNull()
  })

  it('entpackt mit und ohne umgebenden Ordner', async () => {
    for (const prefix of ['', 'package/']) {
      const dir = tmp()
      const file = join(dir, 'a.tgz')
      mkdirSync(join(dir, prefix, 'ui'), { recursive: true })
      writeFileSync(join(dir, prefix, NAME), '{}')
      writeFileSync(join(dir, prefix, 'ui', 'x.html'), 'x')
      await tar.c({ file, gzip: true, cwd: dir }, prefix ? ['package'] : [NAME, 'ui'])
      const dest = join(dir, 'ziel')
      await unpack(file, dest)
      expect(readdirSync(dest).sort()).toEqual([NAME, 'ui'])
    }
  })

  it('lehnt Pfade nach außen, Links und kaputte Archive ab', async () => {
    const ok = { path: NAME, data: '{}' }
    for (const [name, data] of Object.entries({
      aussen: rawTar([ok, { path: '../boese', data: 'x' }]),
      versteckt: rawTar([ok, { path: 'ui/../../boese', data: 'x' }]),
      absolut: rawTar([ok, { path: '/tmp/boese', data: 'x' }]),
      symlink: rawTar([ok, { path: 'l', type: '2', link: '/etc' }]),
      hardlink: rawTar([ok, { path: 'l', type: '1', link: '/etc/hosts' }]),
      ohneManifest: rawTar([{ path: 'x', data: 'x' }]),
      muell: Buffer.from('kein Archiv'),
      leer: Buffer.alloc(0),
    })) {
      const dir = tmp()
      writeFileSync(join(dir, 'a.tgz'), data)
      const dest = join(dir, 'in', 'ziel')
      await expect(unpack(join(dir, 'a.tgz'), dest), name).rejects.toThrow()
      expect(existsSync(dest), name).toBe(false)
      expect(existsSync(join(dir, 'in', 'boese')), name).toBe(false)
    }
  })

  it('lädt das neueste Release und räumt bei Fehlern auf', async () => {
    const src = tmp()
    writeFileSync(join(src, NAME), '{"id":"a.b"}')
    symlinkSync('/etc', join(src, 'link'))
    const serve = async (files: string[]): Promise<(url: string) => Promise<Response>> => {
      await tar.c({ file: join(src, ASSET), gzip: true, cwd: src }, files)
      const body = await readFile(join(src, ASSET))
      return async (url) =>
        url.startsWith('https://api.github.com/')
          ? Response.json({ assets: [{ name: ASSET, browser_download_url: 'https://github.com/a/b/x.tgz' }] })
          : new Response(new Uint8Array(body))
    }
    const work = tmp()
    const r = await download('a/b', work, await serve([NAME]))
    expect(readdirSync(r.dir)).toEqual([NAME])
    r.cleanup()
    await expect(download('a/b', work, await serve([NAME, 'link']))).rejects.toThrow()
    await expect(download('a/b', work, async () => new Response('', { status: 404 }))).rejects.toThrow(/a\/b/)
    await expect(download('a/b', work, async () => Response.json({ assets: [] }))).rejects.toThrow()
    expect(readdirSync(work)).toEqual([])
  })
})
