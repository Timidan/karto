# Karto API

## Local simulator

Use Node 22.23+ with `node:sqlite`, npm, Bash, curl 7.82+ and jq. Start in a clean
checkout at the repository root, with no `.env`, `.env.local` or exported
VTpass keys. No wallet, external accounts or Fiber nodes are needed.

```bash
npm ci
npm run typecheck
npm test
npm run build:api
PORT=43172 npm run start:api
```

In another Bash shell, run the following. It checks both modes before using
the hosted payer. Each order costs 0.02 simulated CKB at the default quote
of ₦50,000 per CKB. Three calls use the full ten-minute allowance for this IP.

```bash
set -eu -o pipefail
api=http://127.0.0.1:43172/api
curl -qfsS "$api/health" | jq -e '.fiberMode == "fiber_sim" and .providerMode == "provider_sim"'
curl -qfsS "$api/catalog?country=NG&category=airtime&productId=mtn" | jq '.product'
for mode in none provider_reject ambiguous_timeout; do
  id=$(curl -qfsS "$api/orders" --json '{"country":"NG","category":"airtime","productId":"mtn","billersCode":"08011111111","phone":"08011111111","amount":1000}' | jq -er '.order.id')
  echo "$mode $id"
  curl -qfsS "$api/orders/$id/pay-demo" --json "{\"faultMode\":\"$mode\"}" |
    jq '[.order.state,.proof.get_invoice.status,.proof.get_payment.status]'
  for attempt in {1..12}; do
    sleep 1
    result=$(curl -qfsS "$api/orders/$id")
    state=$(jq -r '.order.state' <<<"$result")
    if [[ $state == SETTLED || $state == CANCELLED ]]; then break; fi
  done
  jq '[.order.state,.transaction.status,.proof.get_invoice.status,.proof.get_payment.status,.proof.list_channels.payer[0].offered_tlc_balance]' <<<"$result"
  expected=SETTLED
  if [[ $mode == provider_reject ]]; then expected=CANCELLED; fi
  [[ $state == "$expected" ]]
done
```

Expect Paid/Success, Cancelled/Failed and Paid/Success, each ending with
`0x0` held. The last case drops the initial provider reply. The worker
looks up the original request ID without buying twice. Stop the temporary
API with Ctrl+C. For development, Node 22's watcher needs an existing
`.env` file even when empty. After stopping the compiled API, use

```bash
test -e .env || touch .env
PORT=43172 npm run dev:api
```

## Configuration and limits

- Defaults are `HOST=127.0.0.1` and `PORT=3100`. See the [wire contract](../shared/contract.ts).
  The worker runs on startup and every two seconds. Use `POST /api/orders/:id/reconcile`
  for an explicit check. Order URLs grant access to the phone and receipt. Keep them private.
- Without credentials the provider is `provider_sim`. To select `vtpass_sandbox`,
  supply `VTPASS_API_KEY`, `VTPASS_PUBLIC_KEY` and `VTPASS_SECRET_KEY` in a private
  `.env.local` or in the process environment. Use sandbox identifiers and omit
  simulated faults. No production goods are delivered.
- `DEMO_MAX_CKB=20` per hosted payment, three calls per IP per ten minutes,
  `DEMO_DAILY_CKB=200` per UTC day. Accepted cancellations count. These counters
  reset on process restart. The hosted payer supports native CKB only.
- The earlier of `PROVIDER_PENDING_MS=120000` after dispatch and the merchant
  TLC safety cutoff ends the wait for delivery. An unresolved order cancels
  and is parked for review. An explicit recheck can record late delivery.
  Karto absorbs the cost. A settlement with a lost reply can be retried only
  for the same confirmed purchase while the hold is safe. Inspect unresolved
  `SETTLING` orders if the safety window has closed.
- With `FIBER_MODE=live`, an external testnet payer can pay the returned
  `invoice_address` instead of calling `pay-demo`. Karto confirms release at
  the merchant hop only for these payments. Simulated invoices work only
  inside Karto.

## LuxVPS · live Fiber on CKB testnet

`~/karto` runs the [Compose project](../deploy/compose.yaml). The hosted API uses
`FIBER_MODE=live`, `FIBER_CURRENCY=Fibt` and `DEMO_QUOTE_UNITS=100000000`.
One testnet CKB quotes ₦50,000. The provider is the VTpass sandbox. Keep the
server's private `.env` (0600) and `data/` (0700) under the deployment user.
The active database is `data/vtpass-live.sqlite`. The old simulator database
is separate. Keep each database with its own journal files.

`karto-net` owns the network namespace and the `karto-api` DNS alias on
`public_proxy`. The edge sends `/api/*` to `karto-api:3110` and other traffic to
`karto-web:80`. The edge must overwrite X-Forwarded-For with a verified
client IP. Successful pay-demo requests return X-RateLimit-Remaining.
There are no published host ports.

The API and all three fnn v0.10.1 services share that namespace. RPC/P2P
stay on loopback, merchant 8237/8238, payer 8247/8248 and visitor 8257/8258.
Visitor is a separate payer. Leave FIBER_ROUTER unset. Each node mounts
only its own `fiber/nodes/<name>` directory and the read-only `fiber/bin/fnn`.
The node image reads its password inside the container and runs as UID 1000.
Each node gets 120 seconds for SIGTERM shutdown.

### Application updates

Run `deploy/push.sh` locally with frontend dependencies installed. It rebuilds
and updates only the API and web services with `--no-deps`. It excludes node
data, SQLite and credentials. Check the services and the public modes with

```bash
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes luxvps 'cd ~/karto && docker compose ps'
curl -qfsS https://karto.timidan.xyz/api/health | jq '{fiberMode,providerMode,asset,nodes}'
```

For an API-only replacement in `~/karto`, use
`docker compose up -d --no-deps --force-recreate karto-api`.
Keep the namespace owner and Fiber services running during application updates.
For separately planned node maintenance, the runtime image is built in
`~/karto` with `docker build -t karto-fnn:0.10.1 - < Dockerfile.fnn`.
This build takes no node data or credentials.

**Only the server stores are current.** Laptop startup is disabled. Never
start the retired laptop stores or run a second copy of an existing channel
identity. A stale copy can lose channel funds.
