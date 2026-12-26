# Sync: one mailbox for all your devices

How devices share projects and settings and hand over work without being online at the same time. Server:
[`services/sync`](../services/sync), app: `src/main/sync/`. Protocol version: **1**.

## Keys

The first device creates a random 32-byte **sync key**. People carry it to other devices as the **sync code**: key
plus the first 3 bytes of `SHA-256("stellwerk-sync/code" ‖ key)`, in Crockford base32, groups of four, and `@<address>`
if the service is not the default one. Everything else is derived with HKDF-SHA-256 (empty salt):

| `info`                     | Length | Use                                             |
| -------------------------- | ------ | ----------------------------------------------- |
| `stellwerk-sync/1/box`     | 16     | mailbox id, as hex                              |
| `stellwerk-sync/1/token`   | 32     | access token, as base64url without padding      |
| `stellwerk-sync/1/content` | 32     | AES-256-GCM key                                 |
| `stellwerk-sync/1/blob`    | 32     | HMAC-SHA-256 key for block ids (first 16 bytes) |

Content = 12 random bytes nonce ‖ ciphertext ‖ 16 bytes tag, over gzip. Additional data = mailbox id in hex, for blocks
followed by `/<block id>`. The server sees ids, token, size and time, never the key. It stores only the SHA-256 of the
token.

Whoever has the code reads everything. There is no way to remove a single device: turn sync off everywhere, delete the
data from the service and start again with a new code.

## Requests

`Authorization: Bearer <token>`. Every answer carries `X-Stellwerk-Sync: 1`, so that an error page in between is not
taken for “no such mailbox”. The version of a mailbox is its `ETag`.

| Request on `/v1/box/<id>`         | Answer                                                             |
| --------------------------------- | ------------------------------------------------------------------ |
| `GET`, optional `If-None-Match`   | `200` with content, `304` unchanged, `404` no such mailbox         |
| `PUT` with `If-None-Match: *`     | `201` created, `412` exists already                                |
| `PUT` with `If-Match: "<n>"`      | `200` replaced, `412` someone else wrote first: read, merge, retry |
| `DELETE`                          | `204`, removes the blocks too                                      |
| `GET /blobs`                      | `200` with a JSON list of block ids                                |
| `GET`, `PUT`, `DELETE /blob/<id>` | one block; the same id again is `200`, not an error                |

A wrong token answers `404`. Other answers: `401` no token, `413` too large, `428` neither condition given, `429` too
many requests, `507` no space,
`503` busy, try later.

## Content

JSON: `{ "v": 1, "entries": { "<key>": { "at": <ms>, "value": … } } }`. Devices merge entry by entry and the newer one
wins. A device keeps the last state it agreed on; only what differs from it gets a new time. Entries older than that
state are ignored, so a server that returns old content can delay changes but not undo them. Unknown keys are kept.

| Key       | Value                                                                                   |
| --------- | --------------------------------------------------------------------------------------- |
| `s:<key>` | a setting from the app's store                                                          |
| `r:<key>` | a setting from the window (editor, font size, Git view)                                 |
| `p:<id>`  | a project: name, look, subgroups, run profiles, where it was created and its repository |
| `order`   | project ids in display order                                                            |
| `tabs`    | the **active device** with its open tabs and their Claude sessions                      |
| `t:<dev>` | the tracked time of one device: its name and, per part, the ids of the blocks           |

`null` means a project was deleted. Everything is checked on receipt like data from disk.

**Folders** differ between devices. A project is matched by the same place (`~/…`), then by the same repository, also
next to the other projects. If nothing fits, the person picks the folder. Each device keeps its own assignment.

**One device is active** and only it writes `tabs`. “Continue here” on another device fetches the sessions, writes
itself into `tabs` with `If-Match`, and opens the tabs. Terminals that are already open there stay open. One whose
session moved on restarts, and one that was closed elsewhere closes, but only if nothing is running in it. Tabs whose
project has no folder here and sessions without a file travel on unchanged.

**Sessions** are cut into blocks of 2 MB. Transcripts only grow at the end, so usually just the last block is new. Side
files follow as one packed stream. If both devices continued the same session, each keeps its own version.

**Tracked time** travels from every device, active or not. A device publishes the work blocks it recorded itself, one
part per month (`2026-12`, by the start of the block in UTC), as JSON `{ "v": 1, "blocks": […] }`. A block names its
project by the mailbox id, its session, start and end, title, description, topic and commits. Changes a device makes to
a block of another device go into the part `edits`: `{ "v": 1, "edits": [{ "id", "at", … }] }`. For each block the
newest change wins, also against the owner's own state, and the owner publishes the result. Parts are stored as blocks
like sessions; an unchanged month keeps its ids and is not sent again. A device removes its own replaced blocks, the
active device everything that no entry names. Versions before this one delete time blocks while cleaning up, so each
device checks once an hour that its own are still there.

Never included: files and commits, terminal output, passwords, plugin permissions.
