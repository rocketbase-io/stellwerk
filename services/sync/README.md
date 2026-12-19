# stellwerk sync

The mailbox behind “Sync between devices”: projects, settings, open tabs and Claude sessions of your own devices. One
file, Node 24, no packages, no accounts. The server stores encrypted data and cannot read it. Protocol: [docs/sync-protocol.md](../../docs/sync-protocol.md).

```sh
node server.ts
```

## Run your own

The image is `ghcr.io/rocketbase-io/stellwerk-sync:latest` (amd64 and arm64). With its own HTTPS, on a server whose ports
80 and 443 are reachable and whose domain already points to it, take [compose.yaml](compose.yaml) and run:

```sh
SYNC_DOMAIN=sync.example.com docker compose up -d
```

Behind an existing proxy that handles HTTPS:

```sh
docker run -d --restart unless-stopped -p 127.0.0.1:8787:8787 -v stellwerk-sync:/data -e TRUST_PROXY=1 \
  ghcr.io/rocketbase-io/stellwerk-sync:latest
```

Then open Shell › Sync Between Devices… in stellwerk on the first device and enter `https://sync.example.com` as the
service. The sync code contains the address, so the other devices only need the code. Plain `http://` works only for
`localhost`.

To build the image from source: `docker build -t stellwerk-sync services/sync` in the root of the repository.

Run exactly one instance. The data is a single SQLite database in `DATA_DIR`.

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
| `STATS_TOKEN`         | –        | turns on reading the usage counts                                   |

Without `TRUST_PROXY=1` behind a proxy, all clients share one limit. Set it only behind a proxy, otherwise clients can
invent their address. Addresses are kept in memory for the limits and never logged or stored by this service; check what
your proxy logs.

## Usage counts

The app can send anonymous usage data once a week, if the person turned it on. `POST /v1/stats` takes ranges and switches
(`src/shared/stats.ts`), adds one to a counter per week and value, and drops the report, so values cannot be traced back
to each other. Read the counters with the token:

```sh
curl -H "Authorization: Bearer $STATS_TOKEN" https://sync.example.com/v1/stats
```
