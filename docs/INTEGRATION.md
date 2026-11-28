# PS-ACCESS and PSMBFI's on-prem systems: integration guide

This guide is for the PS-ACCESS team and PSMBFI's IT team. It explains how the Member App (phone
and web) reaches the member records that stay on PSMBFI's own servers, what each side builds, and
the decisions to make together before go-live.

**In one sentence:** the apps talk only to the **PS-ACCESS API** (`server/`), and the PS-ACCESS API
talks to PSMBFI's systems through **one seam, the Core Gateway**, which can be connected in three
ways depending on what PSMBFI's network allows.

## 1. The pieces and who owns what

```
 Member App (Android, iOS)  ─┐
                             ├──HTTPS──▶  PS-ACCESS API  ──── Core Gateway seam ────▶  PSMBFI systems of record
 Member portal (web)  ───────┘            (server/)          (http or relay)           (membership, contributions,
                                                                                         MEP, loans, claims, treasury)
```

| Piece | Owner | Holds |
|---|---|---|
| Member App and portal | PS-ACCESS | Nothing permanent. Server records stay in memory and are cleared on sign-out |
| PS-ACCESS API | PS-ACCESS (runs where PSMBFI decides) | Digital sign-in (PIN hashes, sessions, trusted devices), one-time codes, the notification inbox, uploaded documents until PSMBFI fetches them, the outbox of requests waiting for PSMBFI, a short-lived copy of each member's records |
| Core Gateway | PSMBFI (a thin API over their systems), or the relay connector | Nothing of its own: it translates between PSMBFI's tables and PS-ACCESS's record shapes |
| Systems of record | PSMBFI | Everything authoritative: members, contributions, Equity Value rules, loans, claims, payouts |

PSMBFI's systems stay the final word. PS-ACCESS checks requests against the same rules the screens
explain (eligibility, amounts, terms), but PSMBFI's side decides.

## 2. Three ways to connect (choose one)

All three use the same apps and the same PS-ACCESS API. Only `CORE_MODE` and the network differ.

### A. PS-ACCESS API on PSMBFI's servers (`CORE_MODE=http`), **recommended if PSMBFI can host it**

```
 Internet ──HTTPS──▶ PSMBFI firewall / reverse proxy (DMZ) ──▶ PS-ACCESS API ──LAN──▶ Core Gateway ──▶ systems of record
```

- Member data never leaves PSMBFI's premises except to the member's own device.
- PSMBFI publishes one HTTPS address (for example `api.psmbfi.gov.ph`) through their reverse proxy.
- Needs: a Linux VM or container host (Docker or Podman; 2 vCPU, 4 GB RAM is plenty to start), a
  database for PS-ACCESS's own tables (section 7), a TLS certificate.

### B. PS-ACCESS API in a cloud, private link to PSMBFI (`CORE_MODE=http`)

```
 Internet ──HTTPS──▶ PS-ACCESS API (cloud) ══ site-to-site VPN / private link ══▶ Core Gateway (PSMBFI) ──▶ systems of record
```

- PSMBFI hosts nothing public; the cloud side scales and stays up during PSMBFI maintenance.
- Needs: an IPsec VPN or private link, the Core Gateway reachable only through it, mutual TLS
  (`CORE_TLS_CERT`, `CORE_TLS_KEY`, `CORE_TLS_CA`), and a Data Privacy Act review of the cloud region.

### C. PS-ACCESS API in a cloud, outbound-only connector at PSMBFI (`CORE_MODE=relay`)

```
 PS-ACCESS API (cloud) ◀──HTTPS (outbound only)── Relay connector (inside PSMBFI) ──▶ systems of record
```

- **No inbound port is opened into PSMBFI's network.** The connector only makes outbound HTTPS calls:
  1. it pushes each member's records as `member.snapshot` events (all active members once, then on every change) and status changes as ordinary events;
  2. it collects members' requests from `GET /integration/v1/outbox` and reports each result with `POST /integration/v1/outbox/{id}/ack`.
- Members see records as of the connector's last push; new requests show "waiting" for the seconds until the connector collects them.
- Needs: the connector (a small service PSMBFI or PS-ACCESS writes against `openapi/member-api.json`, tag "Integration"), outbound HTTPS to the API.

### Choosing

| Question | A | B | C |
|---|---|---|---|
| Member data stays on PSMBFI premises | Yes | No (cached copy in the cloud) | No (pushed copy in the cloud) |
| PSMBFI opens an inbound port | One HTTPS port on the reverse proxy | No public port; VPN | **None** |
| PSMBFI hosts and patches a server | Yes | Core Gateway only | Connector only |
| Records are live | Yes (30 s cache) | Yes (30 s cache) | As fresh as the last push |
| Works while PSMBFI's systems are down | Last copy + queued requests | Last copy + queued requests | Last copy + queued requests |

## 3. What happens, step by step

**Sign-in.** Member ID or mobile and PIN. The API looks the member up through the Core Gateway, checks the PIN (its own scrypt hash), and sends a 6-digit code by SMS. The code opens a session: a 15-minute access token and a refresh token that changes on every use. Five wrong PINs pause sign-in for 15 minutes. "I forgot my PIN" (registered mobile, code, new PIN) also activates existing members who never had a PIN.

**Reading records.** After sign-in the app asks for everything at once (`GET /v1/me/bootstrap`). The API asks PSMBFI for the member's records, keeps the answer for 30 seconds, and adds the member's notifications. If PSMBFI does not answer, the API serves its last copy (up to 24 hours old), marked `stale`, and the app says when the records are from.

**Sending a request** (loan, claim, assistance, call-back, enrolment). The API checks it, gives it a PS-ACCESS reference the member can read out (`LN-2026-104233`) and sends it to PSMBFI. If PSMBFI does not answer, the request waits in the **outbox**, the member sees it as "waiting to reach PSMBFI's office systems", and the API retries with growing waits until PSMBFI accepts it. **Every command is idempotent on its reference**, so a retry never creates a second loan. Money actions need a fresh SMS code (step-up). Changes to the member's own details (contact, beneficiaries, payout accounts) are not queued: the member is asked to try again later.

**Status changes.** When a loan, claim or payout moves on PSMBFI's side, PSMBFI's system sends an **event** to `POST /integration/v1/events`. The API updates its copy and notifies the member in plain English and Filipino. Events carry the whole current record, can arrive in any order, and are ignored if their `id` was seen before.

**Documents.** Photos and PDFs go to the API first (`POST /v1/uploads`). Claim and enrolment commands carry a `downloadUrl` for each; PSMBFI's side downloads them with the integration key.

## 4. What PSMBFI's side builds

### Core Gateway API (options A and B)

The full contract is **`server/openapi/core-gateway.json`** (OpenAPI 3.1; generate a .NET, Java or PHP server stub from it). The simulator in `server/simulator/` implements it on sample data and is the reference behaviour.

| Route (under `/core/v1`) | Purpose |
|---|---|
| `GET /health` | Is PSMBFI's side up (used to recover quickly after an outage) |
| `GET /members/lookup?memberId=…&mobile=…` | Find a member for sign-in (404 if none) |
| `GET /members/{id}` and `/contributions`, `/equity`, `/coverage`, `/loans`, `/claims`, `/payouts`, `/assist` | The member's records |
| `GET /reference` | Agencies, offices, loan products and rates, benefits |
| `PATCH /members/{id}` | Contact, branch, beneficiaries, payout accounts |
| `POST /loans`, `POST /claims`, `PUT /claims/{id}/documents/{docId}`, `POST /assist`, `POST /callbacks`, `POST /enrolments` | Members' requests, idempotent on `ref` (same ref again: return the existing record) |

Rules: answer 4xx with `{ "error": { "code", "message", "details" } }` for business refusals (the member reads them; use the codes in the contract, such as `not_eligible`, `amount_out_of_range`, `shares_must_total_100`). 5xx, 429 and timeouts make PS-ACCESS serve its last copy and queue requests. Authenticate PS-ACCESS with `CORE_TOKEN` (bearer) and, in production, mutual TLS.

### Events to PS-ACCESS (all options)

`POST {PS-ACCESS}/integration/v1/events` with body `{ "events": [ … ] }` and header
`X-PSAccess-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(INTEGRATION_WEBHOOK_SECRET, "<t>.<raw body>")>`.

| Event | Send when |
|---|---|
| `loan.updated` | A loan changes status (include `previousStatus`; `note` for "returned" or "rejected" reasons) |
| `claim.updated` | A claim changes status or a document is returned (`reupload`) |
| `payout.updated` | Money is sent or settles |
| `contribution.posted` | An ATD remittance is posted (optionally with the new `equity`) |
| `member.updated` | Membership details change at a branch |
| `assist.updated` | A Legal & Travel request is scheduled or closed |
| `message` | Staff send one member a note |
| `member.snapshot` | Relay mode: all of one member's records |

### Relay connector (option C only)

Pushes `member.snapshot` and the events above (signed, as above), polls `GET /integration/v1/outbox`
every few seconds with `Authorization: Bearer <INTEGRATION_API_KEY>`, creates each record in PSMBFI's
systems using the PS-ACCESS `ref`, and acknowledges with the created record or a reason the member will read.

## 5. Security and data privacy

- **Transport:** HTTPS (TLS 1.2+) everywhere; mutual TLS between the API and the Core Gateway; HSTS at the public reverse proxy.
- **Members:** PINs hashed with scrypt; 6-digit SMS codes kept only as HMACs, 5 minutes, 5 tries; access tokens 15 minutes; refresh tokens rotate, and a replayed one ends the session; rate limits on every sign-in route; money actions need a fresh code.
- **Systems:** `CORE_TOKEN` (and mTLS) for the API calling PSMBFI; HMAC-signed events with a 5-minute replay window for PSMBFI calling the API; `INTEGRATION_API_KEY` for the connector and document downloads. Rotate all three on a schedule.
- **Data Privacy Act of 2012:** the API keeps the minimum (sections 1 and 7), the cached copy expires (`CORE_STALE_TTL_SEC`, default 24 h), apps keep server records in memory only, logs redact tokens and signatures, and members can download a copy of their data (`GET /v1/me/export`). PSMBFI's DPO should review the cloud region for options B and C and the uploads retention period.
- **Production guard:** with `NODE_ENV=production` the API refuses to start with demo secrets, console SMS (codes on screen), sample records or presenter tools.

## 6. Field mapping worksheet (fill in with PSMBFI)

Records cross the seam in PS-ACCESS's shapes (`server/src/shared/data/types.ts`). For each field, write where it comes from in PSMBFI's systems.

**Member**

| PS-ACCESS field | Meaning | PSMBFI source |
|---|---|---|
| `id` | Member ID, `PSM-YYYY-NNNNNN` | |
| `firstName`, `middleInitial`, `lastName`, `sex`, `birthDate` | Identity | |
| `rank`, `category` (`uniformed` or `civilian`), `agency` (16 codes), `unit` | Service details | |
| `officeId` | Home branch (`HO`, `RSO-…`) | |
| `joinedAt`, `status` (`active`, `pending`, `lapsed`, `retired`) | Membership | |
| `basePay` | Monthly base pay, for the 3% contribution | |
| `mobile`, `email`, `city`, `province` | Contact (mobile receives the codes) | |
| `beneficiaries[]` (`name`, `relation`, `birthDate`, `share` %, `dependentCover`) | Shares total 100 | |
| `payoutAccounts[]` (`kind`, `provider`, `accountName`, `accountNo`, `primary`, `verified`) | Where money goes | |
| `atdOnFile`, `kycVerified`, `dpaConsentAt`, `missedMonths` | Eligibility inputs | |

**Loan:** `id` (PS-ACCESS ref for app requests), `productId` (`SLP`, `KAB`, `EML`, `CAL`, `MPL`, `POL`), `principal`, `rate`, `termMonths`, `monthly`, `status`, `releasedAt`, `paidInstallments`, `balance`, `timeline[]`, `payoutLabel`.

**Claim:** `id`, `type` (`AHB`, `IHB`, `WIA`, `KIA`, `DEATH`, `DISABILITY`, `DFI`, `MER`), `claimantName`, `claimantRelation`, `incidentDate`, `amountClaimed`, `amountApproved`, `status`, `documents[]` (`status` `received`, `verified`, `reupload`), `timeline[]`.

**Contribution:** `period` (`YYYY-MM`), `amount`, `postedAt`, `source` (`ATD`, `Over the counter`, `Online`), `reference`. **Equity Value** (`equityValue`, `totalContributions`, `dividends`, `months`, `monthly`, `history[]`) is computed by PSMBFI's MEP rules; the sample formula in the prototype is a placeholder.

**Status mapping**

| PS-ACCESS loan status | Shown to members as | PSMBFI status code(s) |
|---|---|---|
| `submitted` | Submitted | |
| `evaluation` | In evaluation | |
| `approved` | Approved | |
| `for_release` | For release | |
| `released` | Released (payments running) | |
| `paid` | Fully paid | |
| `returned` | Needs correction | |
| `rejected` | Declined | |

| PS-ACCESS claim status | Shown to members as | PSMBFI status code(s) |
|---|---|---|
| `submitted` | Filed | |
| `docs_review` | Checking documents | |
| `evaluation` | In evaluation | |
| `approved` | Approved | |
| `for_payout` | For payout | |
| `paid` | Paid | |
| `returned` | Needs a document | |
| `denied` | Denied | |

## 7. Before go-live

| Item | Now (prototype) | Production |
|---|---|---|
| PS-ACCESS's own tables | In memory (`server/src/stores`) | A database (PostgreSQL, SQL Server or Oracle): one table per store with an id and a JSON column is enough to start; same interface |
| References (`LN-2026-…`) | Counter in memory | A database sequence |
| SMS | Console (code shown) | PSMBFI's SMS provider or gateway (`SMS_MODE=http`) |
| Push notifications | Token registration only (`POST /v1/devices/push-token`) | FCM and APNs sending on each notification |
| Fingerprint | Device secret | Android Keystore / iOS Secure Enclave key signing a server challenge (WebAuthn on the web) |
| Phone token storage | AsyncStorage | Keychain / Keystore (react-native-keychain) |
| Uploads | Server disk | A mounted volume or object storage with retention, plus malware scanning |
| Loan products, rates, benefit schedules, Equity Value model | Sample values | Confirmed by PSMBFI; served from `GET /v1/reference` |
| Monitoring | Logs and `/health/ready` | Alerts on `status: degraded`, `outbox.failed > 0`, error rates |

## 8. Trying it today

- **Demo server with sample records:** `cd server && npm install && npm run dev`, then in the app or portal choose More, Data source, PS-ACCESS server.
- **The whole hybrid chain on one machine:** `cd server && docker compose up --build` (API in http mode plus the Core Gateway simulator), or run `npm run dev:simulator` and the API with `CORE_MODE=http` (see `server/README.md`).
- **Outage drill:** `curl -X POST localhost:4010/core/v1/_sim/offline -H 'Authorization: Bearer dev-core-token' -H 'Content-Type: application/json' -d '{"offline":true}'`, then use the app: records show as stale, requests wait, and they go through when you send `{"offline":false}`.
- **Contracts:** `server/openapi/member-api.json` (apps) and `server/openapi/core-gateway.json` (PSMBFI); live docs at `/docs` on both servers.
