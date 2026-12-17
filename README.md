# Karto

Buy airtime, data and bills with CKB over Fiber. The payment is held, not taken: Karto collects it only after the provider confirms delivery, and a failed top-up releases the hold, so there is no refund to chase.

Hosted demo: https://karto.timidan.xyz (CKB testnet, VTpass sandbox). Demo video (1 minute): https://youtu.be/HGgsEJ0WfWo. Built for the Nervos Fiber "Show Me the Use Case" hackathon, December 2026.

## How it uses Fiber

Every order is paid with a Fiber hold invoice.

1. Karto picks a random secret and creates an invoice whose payment hash is the secret's SHA-256 (`new_invoice`). Karto keeps the secret and gives its node only the hash, so the node cannot collect on its own.
2. The buyer pays. The CKB arrives at Karto's shop node and stays locked in the channel (`get_invoice` reports `Received`).
3. Karto checks that the locked payment has more than 30 minutes before it expires, then asks VTpass to deliver.
4. VTpass confirms: Karto reveals the secret with `settle_invoice` and the CKB is collected.
5. VTpass refuses, or gives no answer within 2 minutes (sooner if the locked payment gets close to that 30-minute margin): Karto calls `cancel_invoice` and the CKB goes back to the buyer.

Karto also calls `send_payment` and `get_payment` for the test wallet, a separate payer node it runs, and `list_channels` and `node_info` for balances and the order check.

Each order page has a "Check it yourself" panel. The browser decodes the invoice and checks its signature against the shop node's key. After settlement it checks that the SHA-256 of the revealed secret matches the payment hash. The panel also shows the locked amount, the route, VTpass's answer and the channel funding transactions on the CKB testnet explorer.

## Try the hosted demo

It works on a phone or a laptop. You don't need a wallet: the "Test wallet" pays with Karto's testnet CKB.

1. Open https://karto.timidan.xyz and tap Airtime. The number is filled in with VTpass's sandbox test number 08011111111 ("Delivers").
2. Pick ₦100 and pay with the Test wallet. That costs 0.002 testnet CKB.
3. The order page shows the CKB held, then VTpass's answer, then the payment collected. Open "Check it yourself".
4. Buy again with the "Fails" test number, 08000000001. The hold is released and nothing is collected.

The test wallet makes up to 6 payments per IP address every 10 minutes.

### Pay from your own Fiber node

Karto's shop node has a channel to Bracer, a public testnet router:

- pubkey `0291a6576bd5a94bd74b27080a48340875338fff9f6d6361fe6b8db8d0d1912fcc`
- address `/ip4/18.163.221.211/tcp/8119/p2p/QmbKyzq9qUmymW2Gi8Zq7kKVpPiNA1XUJ6uMvsUC4F3p89`

1. Connect your testnet fnn node to Bracer (`connect_peer`) and open a channel of at least 500 CKB (`open_channel`). fnn keeps 100 CKB in reserve, and Bracer only accepts channels with 400 CKB or more after that.
2. In Karto, tap Pay, choose "Your Fiber node" and copy the `fibt…` invoice.
3. Pay it from your node. Replace `INVOICE`, and the URL if your node's RPC listens elsewhere.

```bash
curl -sS -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"send_payment","params":[{"invoice":"INVOICE"}]}' \
  http://127.0.0.1:8227
```

What has been tested: on 14 December, a second node run by Karto paid an order through Bracer (order `dc9b58fb`, 0.002 CKB, settled in about 12 seconds). That payment used a route pinned by hand with `build_router` and `send_payment_with_router`. A plain `send_payment` from a node whose only channel is to Bracer has not been tried yet.

## Run it locally

You need Node 22.23 or later and npm. The local run uses a simulated Fiber node and a simulated provider, so you don't need a Fiber node, a wallet or any keys.

```bash
git clone https://github.com/Timidan/karto && cd karto
npm ci                                   # root first: the frontend's invoice check needs packages from here
npm test                                 # 9 backend tests
npm run build:api && npm run start:api   # API on http://127.0.0.1:3100
```

In a second terminal, from the same folder:

```bash
cd frontend && npm ci && npm run dev     # app on http://127.0.0.1:5173, /api goes to port 3100
```

Open http://127.0.0.1:5173. The simulator has airtime and data for Nigeria and Kenya. In the pay sheet you choose the provider's answer:

- **Delivers** settles the hold.
- **Refuses** cancels it.
- **Reply lost** drops the provider's first reply. Karto looks the purchase up by its request ID and settles without buying twice.

[`backend/README.md`](backend/README.md) has a script that runs all three cases against the API with curl, plus notes on the hosted setup.

### Configuration

[`.env.example`](.env.example) lists every setting. The API reads `.env` and `.env.local` from the repository root.

```bash
# .env.local: use the VTpass sandbox instead of the simulated provider
VTPASS_API_KEY=...
VTPASS_PUBLIC_KEY=...
VTPASS_SECRET_KEY=...

# .env: use live Fiber nodes instead of the simulator
FIBER_MODE=live
FIBER_CURRENCY=Fibt
SAFE_FULFILLMENT_MARGIN_MS=1800000   # minimum time left on the locked payment before Karto asks VTpass
PROVIDER_PENDING_MS=120000           # how long to wait for VTpass before cancelling
DEMO_MAX_CKB=20                      # largest payment the test wallet makes
DEMO_DAILY_CKB=200                   # the test wallet's daily total
```

With `FIBER_MODE=live`, Karto calls fnn v0.10.1 testnet nodes on 127.0.0.1: the shop node on port 8237 and the payer on 8247, with a funded channel between them. That is how the hosted site runs; [`deploy/compose.yaml`](deploy/compose.yaml) has the full setup. It is not a quick local step, because the nodes need testnet CKB and open channels first.

## What's real and what's mocked

| Part | Status |
|---|---|
| Hold invoice, settle and cancel | Real, on CKB testnet with fnn v0.10.1 |
| Payment from another node through Bracer | Real, on testnet. Done once from Karto's own second node, not yet by anyone else |
| "Test wallet" | A real Fiber payment from a payer node Karto runs and funds, so you can try it without a node. Limits: 20 CKB a payment, 6 payments per IP every 10 minutes, 200 CKB a day |
| Airtime, data and bills | Mocked: VTpass sandbox. Nothing is delivered, and the test number decides the outcome |
| Price | Mocked: fixed at ₦50,000 per CKB, so ₦100 costs 0.002 CKB. The market price is far lower |
| Network | Testnet only |

## Known limitations

- There are no accounts. The order link is the only access control: anyone with it can see the phone number and receipt.
- Phone numbers and invoice secrets are stored unencrypted in SQLite.
- The test wallet's payment limits are kept in memory and reset when the API restarts.
- If VTpass reports delivery after the 2-minute wait, the hold has already been released. Karto marks the order for review and bears the cost.
- Paying in a stablecoin (`UDT_TYPE_SCRIPT`) is in the code but has not been run on the hosted site.
- Simulated invoices can't be paid from a real Fiber node.

## Layout

- `backend/`: Fastify API, the order engine (`src/orders/engine.ts`), the Fiber RPC client, the VTpass and simulated providers, and tests.
- `frontend/`: the React phone app, built with Vite.
- `shared/`: API types and the invoice check that runs in the browser.
- `deploy/`: Docker Compose for the hosted API, web app and fnn nodes.
