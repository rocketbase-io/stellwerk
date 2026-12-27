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

| Variable              | Default  | Meaning                                                                  |
| --------------------- | -------- | ------------------------------------------------------------------------ |
| `PORT`                | `8787`   | port                                                                     |
| `DATA_DIR`            | `./data` | folder of the database                                                   |
| `TRUST_PROXY`         | –        | `1` behind a proxy: takes the client address from `X-Forwarded-For`      |
| `KEEP_DAYS`           | `180`    | a mailbox nobody reads or writes for this long is deleted                |
| `MAX_TOTAL_MB`        | `5120`   | limit for all mailboxes together                                         |
| `MAX_BOX_MB`          | `200`    | limit for the Claude sessions of one mailbox                             |
| `KEEP_BLOB_DAYS`      | `45`     | sessions of an unused mailbox go earlier; devices upload them again      |
| `REQUESTS_PER_MINUTE` | `240`    | per client address                                                       |
| `CREATES_PER_DAY`     | `5`      | new mailboxes per client address                                         |
| `STATS_TOKEN`         | –        | turns on reading the usage counts                                        |
| `BACKUP_DIR`          | –        | folder for a daily snapshot of the database, e.g. `/data/backup`         |
| `BACKUP_KEEP`         | `7`      | snapshots to keep                                                        |
| `PUBLIC_STATS`        | –        | `1` publishes the coarsened usage counts at `/v1/stats/public`           |
| `COUNTRY_DB`          | –        | file with address ranges per country, to count where reports come from   |
| `COUNTRY_HEADER`      | –        | instead: header of the proxy that names the country, e.g. `cf-ipcountry` |

Without `TRUST_PROXY=1` behind a proxy, all clients share one limit. Set it only behind a proxy, otherwise clients can
invent their address. Addresses are kept in memory for the limits and never logged or stored by this service; check what
your proxy logs.

## Backup

Copying the database file while the service runs does not give a safe copy. With `BACKUP_DIR` the service writes a
snapshot once a day, `boxes-YYYY-MM-DD.db`, and keeps the last `BACKUP_KEEP`. Point your file backup at that folder. A
snapshot is a complete SQLite database: to restore, stop the service and put it in place of `boxes.db` in `DATA_DIR`.

Mailboxes are copies of what the devices hold and come back on their own; the usage counts exist only here.

## Usage counts

The app can send anonymous usage data once a week, if the person turned it on. `POST /v1/stats` takes ranges, switches
and the system (`src/shared/stats.ts`: platform, operating system with its major version such as `macos-15` or
`ubuntu-24`, package type, and on Linux Wayland or X11), adds one to a counter per week and value, and drops the report,
so values cannot be traced back to each other. The counters live in the table `stat` of the service's database. Read
them with the token:

```sh
curl -H "Authorization: Bearer $STATS_TOKEN" https://sync.example.com/v1/stats
```

The answer is a list of `{ week, name, value, n }`, newest week first. For the share of each system in the last week:

```sh
curl -s -H "Authorization: Bearer $STATS_TOKEN" https://sync.example.com/v1/stats |
  jq -r 'map(select(.week == .[0].week and (.name == "os" or .name == "reports"))) | .[] | "\(.n)\t\(.name)\t\(.value)"'
```

Deploy the service before an app version that sends new values: it rejects reports with names it does not know.

### Public counts

With `PUBLIC_STATS=1`, `GET /v1/stats/public` answers without a token, for a dashboard on a website (any origin may
fetch it): `{ minimum, weeks: [{ week, complete, reports, counts }] }` for the last two years. A value is named once
at least five reports of a week share it. Rarer values are added up as `other`, so a single installation with a rare
combination cannot be found in the numbers.

### Country

The report itself never names a country. The service can derive it from the address of the request, counts only the
country and neither stores nor logs the address. Two ways to turn that on:

- `COUNTRY_DB=/data/countries.csv.gz`: a file with one range per line, `start,end,country`, IPv4 and IPv6, plain or
  gzipped. The free list “IP to Country Lite” from [DB-IP](https://db-ip.com/db/download/ip-to-country-lite) has this
  form. It is licensed CC BY 4.0, so a page that shows the countries has to credit DB-IP. The service reads the file
  once at start; put a new one in place every few months and restart.
- `COUNTRY_HEADER=cf-ipcountry` behind a proxy or CDN that already knows the country. Needs `TRUST_PROXY=1`.

Without either, no country is counted.
