import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { generateKeyPair, Handshake, MAX_PLAINTEXT, publicKey } from '../src/main/remote/noise'

interface Vector {
  init_prologue: string
  init_static: string
  init_ephemeral: string
  init_remote_static: string
  resp_static: string
  resp_ephemeral: string
  resp_remote_static: string
  handshake_hash: string
  messages: { payload: string; ciphertext: string }[]
}
const hex = (s: string): Buffer => Buffer.from(s, 'hex')
// Aus den Testvektoren von cacophony (github.com/mcginty/snow, tests/vectors/cacophony.txt).
const v = JSON.parse(readFileSync(join(__dirname, 'fixtures/noise-kk.json'), 'utf8')) as Vector

function pair(prologue = Buffer.from('p')): { a: Handshake; b: Handshake } {
  const ka = generateKeyPair()
  const kb = generateKeyPair()
  return {
    a: new Handshake({ initiator: true, local: ka, remote: kb.public, prologue }),
    b: new Handshake({ initiator: false, local: kb, remote: ka.public, prologue }),
  }
}

describe('Noise KK', () => {
  it('leitet öffentliche Schlüssel wie der Vektor ab', () => {
    expect(publicKey(hex(v.init_static)).toString('hex')).toBe(v.resp_remote_static)
    expect(publicKey(hex(v.resp_static)).toString('hex')).toBe(v.init_remote_static)
  })

  it('stimmt mit den Testvektoren überein', () => {
    const a = new Handshake({
      initiator: true,
      local: generateKeyPair(hex(v.init_static)),
      remote: hex(v.init_remote_static),
      prologue: hex(v.init_prologue),
      ephemeral: generateKeyPair(hex(v.init_ephemeral)),
    })
    const b = new Handshake({
      initiator: false,
      local: generateKeyPair(hex(v.resp_static)),
      remote: hex(v.resp_remote_static),
      prologue: hex(v.init_prologue),
      ephemeral: generateKeyPair(hex(v.resp_ephemeral)),
    })
    const m1 = a.write(hex(v.messages[0].payload))
    expect(m1.toString('hex')).toBe(v.messages[0].ciphertext)
    expect(b.read(m1).toString('hex')).toBe(v.messages[0].payload)
    const m2 = b.write(hex(v.messages[1].payload))
    expect(m2.toString('hex')).toBe(v.messages[1].ciphertext)
    expect(a.read(m2).toString('hex')).toBe(v.messages[1].payload)
    const sa = a.finish()
    const sb = b.finish()
    expect(sa.hash.toString('hex')).toBe(v.handshake_hash)
    expect(sb.hash.toString('hex')).toBe(v.handshake_hash)
    v.messages.slice(2).forEach((m, i) => {
      const [from, to] = i % 2 === 0 ? [sa, sb] : [sb, sa]
      const c = from.send.encrypt(hex(m.payload))
      expect(c.toString('hex')).toBe(m.ciphertext)
      expect(to.receive.decrypt(c).toString('hex')).toBe(m.payload)
    })
  })

  it('lehnt einen fremden Schlüssel ab', () => {
    const ka = generateKeyPair()
    const kb = generateKeyPair()
    const stranger = generateKeyPair()
    const prologue = Buffer.from('p')
    const a = new Handshake({ initiator: true, local: stranger, remote: kb.public, prologue })
    const b = new Handshake({ initiator: false, local: kb, remote: ka.public, prologue })
    expect(() => b.read(a.write())).toThrow()
  })

  it('lehnt einen anderen Prolog ab', () => {
    const ka = generateKeyPair()
    const kb = generateKeyPair()
    const a = new Handshake({ initiator: true, local: ka, remote: kb.public, prologue: Buffer.from('1') })
    const b = new Handshake({ initiator: false, local: kb, remote: ka.public, prologue: Buffer.from('2') })
    expect(() => b.read(a.write())).toThrow()
  })

  it('erkennt veränderte, wiederholte und vertauschte Nachrichten', () => {
    const { a, b } = pair()
    b.read(a.write())
    a.read(b.write())
    const sa = a.finish()
    const sb = b.finish()
    const c1 = sa.send.encrypt(Buffer.from('eins'))
    const c2 = sa.send.encrypt(Buffer.from('zwei'))
    const bad = Buffer.from(c1)
    bad[0] ^= 1
    expect(() => sb.receive.decrypt(bad)).toThrow()
    expect(() => sb.receive.decrypt(c2)).toThrow() // Reihenfolge
    expect(sb.receive.decrypt(c1).toString()).toBe('eins')
    expect(() => sb.receive.decrypt(c1)).toThrow() // Wiederholung
    expect(sb.receive.decrypt(c2).toString()).toBe('zwei')
  })

  it('begrenzt die Länge und lehnt Schlüssel kleiner Ordnung ab', () => {
    const { a, b } = pair()
    b.read(a.write())
    a.read(b.write())
    expect(() => a.finish().send.encrypt(Buffer.alloc(MAX_PLAINTEXT + 1))).toThrow()
    const k = generateKeyPair()
    const zero = new Handshake({
      initiator: true,
      local: k,
      remote: Buffer.alloc(32),
      prologue: Buffer.alloc(0),
    })
    expect(() => zero.write()).toThrow()
  })
})
