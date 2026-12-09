# Deploying the sandbox

> **Sandbox only.** A deployment runs Birr Rail's Sandbox provider, and Chapa in test mode at most. It refuses live provider keys at startup and never moves real money. Running it publicly does not make it licensed or compliant with anything: live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

Everything is in [`infra/deploy`](../infra/deploy): one Compose file runs a public sandbox on a single Linux server.

| Service     | What it is                                                                                                                                                |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`     | The only part reachable from the internet, on ports 80 and 443. Gets and renews Let's Encrypt certificates, redirects http to https, and sets HSTS.       |
| `api`       | The API, the Sandbox's checkout page and the API reference, at `https://<API_DOMAIN>`. Caddy does not pass `/metrics` on.                                 |
| `worker`    | Processes provider webhooks, delivers merchants' webhooks, runs the scheduled jobs.                                                                       |
| `migrate`   | Applies new database migrations and exits. The API and the worker start only after it succeeds.                                                           |
| `demo-shop` | The demo shop, at `https://<SHOP_DOMAIN>`. It calls the API as any merchant does, at `https://<API_DOMAIN>`: inside the server, that name leads to Caddy. |
| `dashboard` | The Console, for whoever runs the server. It listens on the server's loopback only: the public sandbox is the demo shop and the docs.                     |
| `postgres`  | Postgres 16 with two databases, `payments` and `demo_shop`, each with its own login. Neither login is a superuser or can open the other's database.       |
| `backup`    | Not a service: `backup.sh` and `restore.sh` run [restic](https://restic.net) in it.                                                                       |

Three images are built from [`infra/deploy/Dockerfile`](../infra/deploy/Dockerfile): the API's, which also runs the worker and the migrations, the Console's and the shop's. The Console and the shop run Next.js's standalone server. Every container runs as an unprivileged user with all Linux capabilities dropped, and the API's containers have read-only file systems. Secrets are read from the environment when a container starts and are never part of an image.

## What you need

- A Linux server with Docker Engine and the Compose plugin, with at least 2 GB of memory and 10 GB of free disk for building the images. Running takes about 0.5 GB of memory. Watch the disk: a build that runs out of space can report success and still leave broken images.
- Ports 80 and 443 open to the internet. Nothing else needs to be.
- Two DNS names pointing at the server, for the API and the shop, before the first start: Caddy asks Let's Encrypt for their certificates straight away.
- Storage that is not on this server for the backups: any [restic repository](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html), such as an S3-compatible bucket.

## First start

On the server:

```sh
git clone https://github.com/ahmeddin12/birr-rail.git /opt/birr-rail
cd /opt/birr-rail/infra/deploy
cp .env.example .env
chmod 600 .env
```

Fill in `.env`. Make each secret with `openssl rand -hex 32`. Leave the two `DEMO_SHOP_` settings empty for now. Then:

```sh
docker compose up --detach --build
docker compose ps                         # migrate exited 0; the rest running, api healthy
curl https://<API_DOMAIN>/ready           # {"status":"ready","checks":{"database":"up"}}
```

The build takes several minutes. `docker compose logs --follow api worker` shows what is happening.

### The demo shop's merchant

The shop is a merchant like any other, so it needs an API key and a webhook secret. Create the merchant:

```sh
docker compose run --rm api node dist/cli/create-merchant.js "Demo Shop"
```

Put the key it prints into `.env` as `DEMO_SHOP_API_KEY`. Then point the merchant's webhooks at the shop:

```sh
key=$(grep '^DEMO_SHOP_API_KEY=' .env | cut -d= -f2-)
curl -X PUT https://<API_DOMAIN>/v1/merchant/webhook-endpoint \
  -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
  -d '{"url":"https://<SHOP_DOMAIN>/api/webhooks/birr-rail"}'
```

Put the `secret` from the answer into `.env` as `DEMO_SHOP_WEBHOOK_SECRET`, and restart the shop with its settings:

```sh
docker compose up --detach demo-shop
```

Now buy something at `https://<SHOP_DOMAIN>`. Within a few seconds of paying, the order page should show the `payment.succeeded` webhook the shop received. That delivery leaves the server and comes back in through Caddy, as any merchant's would: it is the one check a laptop cannot make (see [what has been verified](#what-has-been-verified)).

## The Console

The Console is not on the internet. Reach it through an SSH tunnel, then open http://localhost:3100 and sign in with an API key:

```sh
ssh -L 3100:127.0.0.1:3100 you@<server>
```

## Updating

```sh
cd /opt/birr-rail && git pull
cd infra/deploy && docker compose up --detach --build
```

Compose rebuilds the images, runs `migrate`, and replaces the API, the worker and the apps. Expect a few seconds when the API does not answer: this kit does not do zero-downtime deploys. Read new migrations before deploying them, as the [runbook](runbook.md#routine-tasks) says.

## Backups

`backup.sh` dumps both databases and stores the dumps in the restic repository from `.env`, encrypted with `RESTIC_PASSWORD`. It keeps 7 daily, 4 weekly and 6 monthly snapshots. A dump that fails stops the script before anything is stored, so a backup is never a partial dump.

The backups hold everything in the databases, including the bodies of provider webhooks, which can carry customers' names, emails and phone numbers. Keep a copy of `RESTIC_PASSWORD` somewhere other than this server: without it, the backups cannot be read.

Once, to create the repository and check that it works:

```sh
docker compose run --rm backup init
./backup.sh
docker compose run --rm backup snapshots
```

Then every night, from cron. As root, in `/etc/cron.d/birr-rail-backup`:

```
30 2 * * * root cd /opt/birr-rail/infra/deploy && ./backup.sh >> /var/log/birr-rail-backup.log 2>&1
```

Cron says nothing when a job fails. Look at the log, or better, have something alert you when the newest snapshot is more than a day old. Once a month, `docker compose run --rm backup check --read-data-subset 10%` reads back a tenth of the stored data to prove it is intact.

## Restoring

`restore.sh` restores a database into a new one beside it, never over the live one:

```sh
./restore.sh payments              # the latest snapshot, into payments_restored
./restore.sh payments 4bd2a6c1     # or a given snapshot, from `backup snapshots`
```

Compare the two, then swap them with the apps stopped:

```sh
docker compose stop api worker demo-shop dashboard
docker compose exec postgres psql -U postgres \
  -c 'ALTER DATABASE payments RENAME TO payments_before_restore' \
  -c 'ALTER DATABASE payments_restored RENAME TO payments'
docker compose up --detach
```

When all is well, drop `payments_before_restore`. The demo shop's database works the same way, with `demo_shop`.

**On a new server**, start Postgres alone first (`docker compose up --detach postgres`), with the same `.env`, so it creates the two logins. Restore both databases, swap them in, then start the rest.

## What has been verified

The whole kit was run on a laptop on December 8, 2026, with `api.localhost` and `shop.localhost` in place of public names: Caddy gives those certificates from its own local authority instead of Let's Encrypt.

- **Start.** `migrate` applied all 14 migrations and exited 0. The API started only after it, and the shop and the Console only once the API was healthy. Nothing was published but Caddy's ports 80 and 443, and the Console on 127.0.0.1.
- **Through Caddy.** http redirected to https, and both names sent HSTS. `/health`, `/ready` and `/docs` answered. `/metrics`, `/METRICS`, `/metrics/` and `/metrics?x=1` were `404`, even with the right token; inside the server's network, `/metrics` with the token answered.
- **A purchase, in a real browser.** Bought in the shop, paid on the Sandbox checkout at the API's name, and came back to the order. The worker processed the Sandbox's webhook and the payment succeeded. Signed in to the Console at http://localhost:3100: the payment was listed, and the session cookie was `Secure`, `HttpOnly` and `SameSite=Strict`.
- **Refused at start.** A live Chapa key, in the API and in the worker, and private webhook targets switched on. Each exited with an error that does not repeat the value.
- **Rate limits behind Caddy.** 11 Console sign-in attempts, each with a different forged `X-Forwarded-For`: the 11th got `429`. A different client was still let in.
- **Backup and restore.** `backup.sh` stored both dumps in one snapshot and left nothing behind on the server. `restore.sh` restored both databases from it: every table's rows, compared by count and checksum, and the whole schema were identical to the databases at the moment of the backup, while the live ones had moved on. Swapped in with the commands above, the API served the restored data: a payment made after the backup was gone, new payments worked, and an Idempotency-Key used before the backup still returned its original answer.
- **Running.** About 420 MB of memory for everything, idle. The worker stopped cleanly within a second.

Not verified, because each needs a real server:

- certificates from Let's Encrypt;
- the shop receiving its webhooks: their URL must resolve to a public address, so on a laptop the API refuses it (`webhook_url_rejected`), as it should;
- a restic repository in real off-server storage, such as an S3 bucket;
- the nightly cron job, and days of running.
