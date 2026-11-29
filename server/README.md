# PS-ACCESS API server

The backend of the PS-ACCESS Member App: one API for the phone app and the web portal, connected
to PSMBFI's on-prem systems through a single seam (the Core Gateway). How it fits PSMBFI's network,
what PSMBFI builds, security and the field mapping: **[docs/INTEGRATION.md](../docs/INTEGRATION.md)**.

Node 22 or newer, TypeScript, Fastify 5, TypeBox schemas (which are also the OpenAPI documents).

## Run it

```bash
cd server
npm install
npm run dev
```

The API is on http://127.0.0.1:4000 with Swagger UI at http://127.0.0.1:4000/docs. It starts in
`mock` mode: the same sample records as the apps, the sample member `PSM-2012-004512` with PIN
`123456`, one-time codes shown in the log and returned to the app (`devCode`), and presenter tools on.

Point the apps at it: **More, then Data source, then PS-ACCESS server** (phone or web), or build the
web portal with `VITE_DATA_SOURCE=server VITE_API_URL=http://127.0.0.1:4000`. The Android emulator
reaches your computer at `http://10.0.2.2:4000`, the iOS simulator at `http://localhost:4000`, and a
real phone at your computer's LAN address (start the server with `HOST=0.0.0.0`).

### The whole hybrid chain on one machine

The Core Gateway simulator plays PSMBFI's side: it serves `openapi/core-gateway.json` on sample
data and sends signed events back when its back office moves a loan or claim.

```bash
npm run dev:simulator
```

```bash
CORE_MODE=http CORE_BASE_URL=http://127.0.0.1:4010/core/v1 CORE_TOKEN=dev-core-token \
CORE_SIMULATOR_CONTROL=true SEED_DEMO=true npm run dev
```

Or both in containers: `docker compose up --build`.

Outage drill: switch the simulator off and on, and watch the app show stale records, keep requests
waiting, and deliver them on recovery.

```bash
curl -X POST http://127.0.0.1:4010/core/v1/_sim/offline -H 'Authorization: Bearer dev-core-token' \
  -H 'Content-Type: application/json' -d '{"offline":true}'
```

### Hosted demo on AWS

[`scripts/deploy-aws.sh`](scripts/deploy-aws.sh) runs this server on Amazon ECS Express Mode in
Singapore: one Fargate task (ARM64) behind a load balancer with its own HTTPS address, the image in
Amazon ECR, the secrets in SSM Parameter Store, in demo mode ([`deploy/aws-demo.env`](deploy/aws-demo.env):
sample records and member, codes on screen, presenter tools, any web portal address allowed to call).
With the AWS CLI signed in and Docker running, from the repository root:

```bash
server/scripts/deploy-aws.sh                  # build origin/main and deploy it
REF=feature/x server/scripts/deploy-aws.sh    # another branch, tag or commit
```

The first run creates the roles, secrets, image repository and service, which takes several minutes,
and prints the address. Enter that address in the apps under **More, Data source, PS-ACCESS server**
(or set it as `VITE_API_URL` in `webapp/.env.production` to offer it by default). Later runs only
build and deploy the new image, and the address stays the same. Demo data lives in memory, so it runs
exactly one task, and each deploy or restart starts it fresh.

While the service exists it charges about US$1.40 a day (roughly US$42 a month in Singapore), used or
not: the load balancer, its public IP addresses and the task. There is no pause. To stop the charges,
delete the service, which also removes its load balancer:

```bash
aws ecs delete-express-gateway-service --region ap-southeast-1 \
  --service-arn arn:aws:ecs:ap-southeast-1:<account-id>:service/default/psaccess-api
```

The image, secrets and roles stay (free, or under a cent a month), so running the script again brings
the demo back in about ten minutes, at a new address. To remove everything, also delete the ECR
repository `psaccess-api`, the parameters under `/psaccess-api/` and the role `psaccess-api-task-execution`.

### Hosted demo on Render (alternative)

[`render.yaml`](../render.yaml) at the repository root runs this folder's Dockerfile as one
always-on Render web service in Singapore, in demo mode: sample records and member, codes on
screen, presenter tools, any web portal address allowed to call. In Render choose **New, Blueprint**,
pick this repository and branch `main`, then **Apply**. Render generates the secrets and gives the
service an address such as `https://psaccess-api.onrender.com`. Open `/health/ready` there, then
enter the address in the apps under **More, Data source, PS-ACCESS server**.

Demo data lives in memory, so it needs exactly one instance, and a restart or new deploy starts it
fresh. Vercel and other serverless hosts cannot run this server: they keep nothing in memory between
requests and run no background work (the outbox). The real server runs where PSMBFI decides, with
`NODE_ENV=production` (see [docs/INTEGRATION.md](../docs/INTEGRATION.md)).

## Where records come from: `CORE_MODE`

| Mode | For | How |
|---|---|---|
| `mock` | Demos, development, tests | Sample data inside this server (`src/core/mock.ts`) |
| `http` | PSMBFI exposes a Core Gateway (on their LAN, or over a VPN) | `src/core/http.ts`: timeouts, one safe retry, a circuit breaker, optional mutual TLS |
| `relay` | PSMBFI opens no inbound port | PSMBFI's connector pushes records and collects requests (`src/core/relay.ts`) |

In every mode: if PSMBFI's systems do not answer, members still sign in, see their last records
(marked stale) and send requests, which wait in the outbox and go through when PSMBFI is back.

## Commands

| Command | Does |
|---|---|
| `npm run dev` / `npm run dev:simulator` | Run from source, restart on change |
| `npm test` | API tests: sign-in and security, records, loans, claims and uploads, hybrid paths over HTTP (simulator, outage and outbox, signed events, relay), the hosted demo settings (AWS, Render) |
| `npm run typecheck` | TypeScript |
| `npm run build` | Bundle `dist/index.js` and `dist/simulator.js` (`npm start` runs the API) |
| `npm run openapi` | Write `openapi/member-api.json` and `openapi/core-gateway.json` |

The shared model (`src/shared/`) is copied from the web version by `npm run sync:webapp` at the
repository root. Do not edit it here.

## Settings

Environment variables, all listed with defaults in [`.env.example`](.env.example). In production
(`NODE_ENV=production`) the server refuses to start with demo secrets, console SMS, sample records
or presenter tools.

## Code

```
src/
  index.ts, app.ts         start; build plugins, services and routes
  config.ts                settings from the environment, with production guards
  core/                    THE SEAM: gateway.ts (interface), mock.ts, http.ts, relay.ts,
                           routes.ts and schemas.ts (the Core Gateway API), events.ts (signed events)
  services/                auth (PIN, codes, sessions, devices), members (cache, stale copy,
                           requests), outbox, events, notifications, uploads, sms
  domain/                  record builders, notification words, loan rules
  routes/                  /v1 Member API, /integration/v1 (PSMBFI's side), /v1/dev (presenter tools)
  http/                    schemas (TypeBox), errors, auth hooks, idempotency
  stores/                  what PS-ACCESS keeps (async tables; in memory now, a database later)
  shared/                  the apps' data model and API contract (copied, do not edit)
simulator/                 the Core Gateway simulator (PSMBFI's side on sample data)
openapi/                   generated API documents (hand-over to PSMBFI's IT team)
test/                      Vitest suites
```
