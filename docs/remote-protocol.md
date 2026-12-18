# Devices: protocol between two stellwerk instances

This describes how two devices running stellwerk find each other, pair, and exchange terminals and sessions. It is
the shared basis for everything that speaks this protocol: stellwerk on the Mac (`src/main/remote/`) today, a relay
server and an iOS app later (both in their own repositories).

Protocol version: **1** (`REMOTE_PROTOCOL` in `src/shared/remote.ts`).

## Principles

- Off by default. A device listens and announces itself only while the feature is on.
- Nothing goes through a service of ours. Today the two devices talk directly over the local network.
- Encryption is its own layer between the two devices and does not depend on the transport. A relay server placed in
  between later sees only ciphertext and the two device ids.
- Only paired devices get anything. Pairing happens once and needs a person at both devices.
- A paired device may read and control terminals and copy Claude sessions and the code state of a tab. It gets no
  other file access. Whoever can type into your terminal can run commands as you: pair only your own devices.

## Identity

Each device has a static X25519 key pair. The secret key is stored encrypted with the OS keychain (`safeStorage`);
without a keychain the feature does not start.

```
deviceId = hex( SHA-256( len("stellwerk-device-v1") ‖ "stellwerk-device-v1" ‖ len(publicKey) ‖ publicKey )[0..16] )
```

`len()` is a 4-byte big-endian length (all hashes of the pairing use this framing). The id is therefore a
fingerprint of the key: nobody can claim the id of another device.

## Finding each other

- Bonjour/mDNS service `_stellwerk._tcp`, TXT record `id` (device id), `name`, `v` (protocol version).
- Or by hand: `host:port` as shown in the device list.

Only addresses of the local network are dialled and accepted (loopback, RFC 1918, link-local, IPv6 ULA/link-local).
What mDNS says is a hint only; identity is proven by the handshake.

## Transport

WebSocket, one connection per pair of devices, on a port chosen by the OS. The server rejects requests with an
`Origin` header (browsers), non-local addresses and frames larger than 70 000 bytes; no compression.

Text frames carry JSON in the clear (hello, pairing). Binary frames carry Noise messages.

## Hello

Both sides send, the dialling side first:

```json
{ "t": "hello", "v": 1, "mode": "session", "id": "<deviceId>", "name": "<device name>" }
```

`mode` is `session` (paired devices) or `pair`. A side that cannot continue answers
`{ "t": "no", "why": "version" | "unknown" | "refused" }` and closes (`unknown` and `version` also carry `id` and
`name` so the caller can offer pairing or name the device). Everything in the hello is unauthenticated.

## Pairing (`mode: "pair"`)

Key exchange with a commitment, then a person compares a six-digit code on both devices (numeric comparison, as
with Bluetooth). I = the device that dials, R = the other.

| Step | Direction | Message                                                                         |
| ---- | --------- | ------------------------------------------------------------------------------- |
| 1    | I → R     | `{ "t": "commit", "hash": b64( H("stellwerk-pair-commit-v1", keyI, nonceI) ) }` |
| 2    | R → I     | `{ "t": "key", "key": b64(keyR), "nonce": b64(nonceR) }`                        |
| 3    | I → R     | `{ "t": "reveal", "key": b64(keyI), "nonce": b64(nonceI) }`                     |
| 4    | both      | `{ "t": "ok" }` once the person confirmed, or `{ "t": "no", "why": "refused" }` |

- Nonces are 32 random bytes. R checks the commitment against step 3; both check that `deviceId` from the hello
  matches the key.
- Code = `uint32be( H("stellwerk-pair-code-v1", keyI, keyR, nonceI, nonceR)[0..4] ) mod 1 000 000`, six digits.
- Because I is bound before it sees R's nonce and R's nonce is random, a machine in the middle cannot search for
  keys that produce equal codes: it succeeds with 1 in 1 000 000 per attempt, and every attempt needs a person to
  confirm on both devices.
- The pairing is stored only when both sides sent `ok`. Then the connection closes and a normal session connection
  follows.
- Limits: one pairing at a time, two minutes, at most five incoming attempts per ten minutes.
- A device accepts a pairing request only while its Devices view is open; otherwise it answers `refused`. The
  confirm button has no focus and works only after a moment, so a keystroke meant for a terminal cannot confirm.

Why not "type the code on the other device": comparing a typed code is only safe with a PAKE; numeric comparison
gives the same protection with the primitives available everywhere.

## Session (`mode: "session"`)

`Noise_KK_25519_AESGCM_SHA256` ([Noise specification](https://noiseprotocol.org/noise.html), revision 34). Both
static keys are known from the pairing, so the handshake authenticates both sides and gives forward secrecy.

- Prologue: `stellwerk-remote/1/<initiatorId>/<responderId>` (UTF-8).
- Two handshake messages (`-> e, es, ss` / `<- e, ee, se`), empty payloads, as binary frames.
- A device not in the list of paired devices is refused before the handshake; a handshake that fails ends the
  connection. Neither ever removes a pairing.
- The first handshake message can be replayed by anyone who recorded it. The responder therefore treats the
  connection as open only after the first transport message of the initiator decrypted (the initiator sends `info`
  at once), and checks again at that moment that the device is still paired with the key used.

Implemented in `src/main/remote/noise.ts` with X25519, AES-256-GCM, SHA-256 and HKDF from `node:crypto`; checked
against the cacophony test vector (`test/fixtures/noise-kk.json`). CryptoKit on iOS provides the same primitives.

### Application messages

Each message is a JSON object with a type `t`, UTF-8 encoded, at most 8 MiB. It is cut into pieces of at most
65 518 bytes; each piece is one Noise transport message: 1 flag byte (`1` = last piece, `0` = more follow) + data.

**Unknown types are ignored.** That is how newer versions add messages (for example the prepared view of the iOS
app: tabs with status, Claude's last replies as text, approvals).

| `t`        | Direction       | Fields                                        | Meaning                                                    |
| ---------- | --------------- | --------------------------------------------- | ---------------------------------------------------------- |
| `info`     | both            | `name`                                        | device name (also after a rename)                          |
| `tabs`     | both            | `tabs: WireTab[]`                             | all tabs of the device; sent on connect and on change      |
| `unpaired` | both            | –                                             | the sender removed the pairing; the receiver does the same |
| `open`     | viewer → origin | `tab`, `mode`, with `control`: `cols`, `rows` | start watching a tab                                       |
| `snapshot` | origin → viewer | `tab`, `mode`, `data`, `cols`, `rows`         | scrollback so far and the mode granted                     |
| `data`     | origin → viewer | `tab`, `data`                                 | terminal output                                            |
| `size`     | origin → viewer | `tab`, `cols`, `rows`                         | terminal size changed                                      |
| `mode`     | origin → viewer | `tab`, `mode`                                 | mode changed by the origin (control taken away)            |
| `input`    | viewer → origin | `tab`, `data` (≤ 64 KiB)                      | keystrokes; accepted only from the controlling device      |
| `resize`   | viewer → origin | `tab`, `cols`, `rows`                         | accepted only from the controlling device                  |
| `close`    | viewer → origin | `tab`                                         | stop watching                                              |
| `end`      | origin → viewer | `tab`                                         | tab closed, access ended or refused                        |
| `req`      | both            | `id` (16 hex), `kind`, `body`                 | request                                                    |
| `blob`     | answer          | `id`, `name`, `data` (base64, ≤ 256 KiB)      | part of a large value of the answer                        |
| `res`      | answer          | `id`, `ok`, `body` or `error`                 | end of the answer; `error` is a short code word            |

`WireTab`: `id`, `name`, `project`, `repo` (`host/path` of `origin`, used to match projects on both devices),
`folder`, `branch`, `tool`, `claudeStatus`, `sessionId`. No paths, no prompt text.

Rules of the origin: `mode` is `read` or `control`; one controlling device per tab (a new one demotes the previous
to `read`); while a tab is controlled, its size follows the controlling device. A viewer that does not drain its
connection (more than 16 MiB waiting) is dropped. The person at the origin sees who reads or controls and can
disconnect them; a disconnected device cannot open that tab again for five minutes, and a viewer does not reopen a
tab by itself after `end`. A viewer must not answer terminal queries found in the output (cursor position, device
attributes, colours): the terminal at the origin already does.

### Requests (take over)

At most two at a time per device, an answer at most 256 MiB in total.

| `kind`         | `body`                                          | Answer                                                                                                          |
| -------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `take-info`    | `tab`, `base` (HEAD of the asking side or null) | `sessionId`, `branch`, `head`, `changes`, `block`                                                               |
| `take-session` | `tab`                                           | `sessionId`, `files: string[]`; blobs `f0`, `f1`, …                                                             |
| `take-code`    | `tab`, `base`                                   | `block`, or `branch`, `head`, `base`, `untracked: {path, executable}[]`; blobs `bundle`, `patch`, `u0`, `u1`, … |

- `take-session`: the transcript (`main`) and the files of the session's folder, relative paths.
- `take-code`: `bundle` = `git bundle` of `base..HEAD`, `patch` = `git diff --binary HEAD`, `u<n>` = new,
  non-ignored files. Ignored files never travel.
- `block` names why the code state cannot come along: `notAhead`, `detached`, `busyThere`, `special` (links,
  submodules, a nested repository, LFS), `tooLarge` (over 50 MiB), `noRepo`, `failed`.
- `sessionId` is a UUID and must be the one the tab announced.

The receiving side trusts none of it. It stores the session first and applies the code state only if its own folder
has no open changes and no operation in progress, its HEAD equals `base`, the bundle passes `fsck` and leads to
exactly the announced commit (fast-forward only), neither commits nor patch contain links or submodules, the patch
applies cleanly, the branch name is an ordinary one, and no new file would overwrite anything, pass through a link,
leave the repository or touch a `.git` at any level. No hooks run while it is applied. Never `--force`, never
`reset --hard`; the origin is only read. The code itself is as trusted as a pull from that device. The session then continues as a session of its own
(`claude --resume <id> --fork-session`); the tab on the origin stays open.

## Later: relay server and iOS app

- **Relay:** a second transport. Devices connect out to a server and address each other by device id; the server
  forwards frames. Hello, pairing and the Noise session stay exactly as above, so the server learns ids, timing and
  sizes, never content. The pairing code protects against a malicious relay in the same way as against the network.
- **iOS:** pairs like a Mac. It adds message types for a prepared view instead of a raw terminal; older Macs ignore
  them, and a capability list in `info` tells the app what the Mac can answer.
