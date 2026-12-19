# stellwerk sync

The mailbox behind “Sync between devices”: projects, settings, open tabs and Claude sessions of your own devices. One
file, Node 24, no packages, no accounts. The server stores encrypted data and cannot read it. Protocol: [docs/sync-protocol.md](../../docs/sync-protocol.md).

```sh
node server.ts
# or
docker build -t stellwerk-sync . && docker run -p 8787:8787 -v stellwerk-sync:/data stellwerk-sync
```

Run one instance behind a proxy that terminates TLS. The data is a single SQLite database in `DATA_DIR`.

| Variable              | Default  | Meaning                                                             |
| --------------------- | -------- | ------------------------------------------------------------------- |
| `PORT`                | `8787`   | port                                                                |
| `DATA_DIR`            | `./data` | folder of the database                                              |
| `TRUST_PROXY`         | –        | `1` behind a proxy: takes the client address from `X-Forwarded-For` |
| `KEEP_DAYS`           | `180`    | a mailbox nobody reads or writes for this long is deleted           |
| `MAX_TOTAL_MB`        | `5120`   | limit for all mailboxes together                                    |
| `MAX_BOX_MB`          | `200`    | limit for the Claude sessions of one mailbox                        |
| `KEEP_BLOB_DAYS`      | `45`     | sessions of an unused mailbox go earlier; devices upload them again |
| `REQUESTS_PER_MINUTE` | `240`    | per client address                                                  |
| `CREATES_PER_DAY`     | `5`      | new mailboxes per client address                                    |

Without `TRUST_PROXY=1` behind a proxy, all clients share one limit. Set it only behind a proxy, otherwise clients can
invent their address. Addresses are kept in memory for the limits and never logged or stored by this service; check what
your proxy logs.
