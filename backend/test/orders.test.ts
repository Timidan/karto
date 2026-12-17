import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { FastifyInstance } from "fastify";
import type {
  CatalogResponse, CreateOrderResponse, FaultMode, OrderDetail, WalletResponse,
} from "../../shared/contract.ts";
import { buildApp } from "../src/app.ts";
import { paymentResult } from "../src/providers/vtpass.ts";
import { config } from "../src/config.ts";

function start(t: TestContext, options: NodeJS.ProcessEnv = {}) {
  const service = buildApp(config({ DB_PATH: ":memory:", RECONCILE_INTERVAL_MS: "60000", ...options }));
  t.after(async () => { await service.app.close(); });
  return service;
}

async function create(app: FastifyInstance) {
  const ref = { country: "NG", category: "data", productId: "mtn-data" };
  const catalog = (await app.inject("/api/catalog?" + new URLSearchParams(ref))).json<CatalogResponse>();
  const response = await app.inject({ method: "POST", url: "/api/orders", payload: {
    ...ref, variationCode: catalog.product!.variations[0]!.code, billersCode: "08011111111", phone: "08011111111" } });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<CreateOrderResponse>().order;
}
async function action(app: FastifyInstance, id: string, route: string, faultMode?: FaultMode) {
  const response = await app.inject({ method: route ? "POST" : "GET", url: `/api/orders/${id}${route}`,
    payload: faultMode && { faultMode } });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<OrderDetail>();
}
async function payer(app: FastifyInstance) {
  return (await app.inject("/api/wallet")).json<WalletResponse>().channels.payer[0]!;
}

test("VTpass only confirms delivered 000 and never treats a pay rejection code on requery as uncharged", () => {
  const status = (code: string, status?: string) =>
    paymentResult("id", { code, requestId: "id", content: { transactions: { status } } }, "pay").status;
  assert.equal(status("000", "delivered"), "SUCCESSFUL");
  const unbound = { code: "000", content: { transactions: { status: "delivered" } } };
  assert.equal(paymentResult("id", unbound, "requery").status, "PROCESSING");
  assert.equal(paymentResult("id", { ...unbound, requestId: "other" }, "pay").status, "PROCESSING");
  for (const code of ["016", "040"]) assert.equal(status(code), "REFUNDED");
  for (const code of ["010","011","012","013","017","018","027","028","085","087","091"]) {
    assert.throws(() => status(code), /rejected before processing/);
    assert.equal(paymentResult("id", { code }, "requery").status, "PROCESSING");
  }
  for (const code of ["000","014","019","099","089","083","044","030","999"]) assert.equal(status(code), "PROCESSING");
  assert.equal(paymentResult("id", null, "pay").status, "PROCESSING");
});

test("demo cap refuses a 3.5 CKB order before Fiber and leaves the order open", async t => {
  const { app, fiber } = start(t, { DEMO_MAX_CKB: "3", DEMO_QUOTE_UNITS: "50000000000" });
  const order = await create(app);
  const lookup = t.mock.method(fiber, "getInvoice");
  const response = await app.inject({ method: "POST", url: `/api/orders/${order.id}/pay-demo` });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "The test wallet pays up to 3 CKB per order. Pick a smaller amount, or pay from your own Fiber node.");
  assert.equal(lookup.mock.callCount(), 0);
  assert.deepEqual((await action(app, order.id, "")).order, order);
});

test("Open → Received/Inflight → SUCCESSFUL → Paid/Success transfers held liquidity", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, fiber } = start(t, { FIBER_ROUTER: "true", PROVIDER_PENDING_MS: "600000" });
  const before = await payer(app);
  const order = await create(app);
  assert.equal(order.tlc_expiry_at, null);
  const open = await action(app, order.id, "");
  assert.equal(open.proof.get_invoice?.status, "Open");
  assert.ok(open.check.preimage === null);
  const held = await action(app, order.id, "/pay-demo");
  assert.ok(held.check.preimage === null);
  assert.equal(held.proof.get_invoice?.status, "Received");
  assert.equal(held.proof.get_payment?.status, "Inflight");
  assert.equal(held.transaction?.status, "PROCESSING");
  const channels = held.proof.list_channels;
  const amount = BigInt(order.assetAmount);
  assert.equal(BigInt(channels.payer[0]!.offered_tlc_balance), amount);
  assert.equal(BigInt(channels.merchant[0]!.received_tlc_balance), amount);
  assert.equal(channels.router?.length, 2);
  assert.equal(held.order.tlc_expiry_at, Number(channels.merchant[0]!.pending_tlcs[0]!.expiry));
  t.mock.timers.tick(301_000); // invoice initiation window ended, held TLC still safe
  const [paid, concurrent] = await Promise.all([
    action(app, order.id, "/reconcile"), action(app, order.id, "/reconcile"),
  ]);
  assert.equal(concurrent.order.state, "SETTLED");
  assert.equal(paid.transaction?.status, "SUCCESSFUL");
  assert.equal(paid.order.state, "SETTLED");
  assert.equal(paid.proof.get_invoice?.status, "Paid");
  assert.equal(paid.proof.get_payment?.status, "Success");
  assert.ok(paid.check.preimage);
  const digest = createHash("sha256").update(Buffer.from(paid.check.preimage.slice(2), "hex")).digest("hex");
  assert.equal("0x" + digest, order.payment_hash);
  t.mock.method(fiber, "getInvoice").mock.mockImplementationOnce(async () => ({ ...paid.proof.get_invoice!, status: "Received" }));
  assert.ok((await action(app, order.id, "")).check.preimage === null);
  const after = await payer(app);
  assert.equal(BigInt(after.offered_tlc_balance), 0n);
  assert.equal(BigInt(before.local_balance) - BigInt(after.local_balance), amount);
  assert.equal(BigInt(after.remote_balance) - BigInt(before.remote_balance), amount);
  await assert.rejects(fiber.cancelInvoice(order.payment_hash));
});

test("REFUNDED cancels the hold and a repeat send succeeds on the same channel", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, fiber } = start(t);
  const cancel = t.mock.method(fiber, "cancelInvoice");
  const before = await payer(app);
  const order = await create(app);
  assert.equal((await action(app, order.id, "/pay-demo", "provider_reject")).proof.get_invoice?.status, "Received");
  t.mock.timers.tick(500);
  const failed = await action(app, order.id, "/reconcile");
  assert.equal(failed.transaction?.status, "REFUNDED");
  assert.equal(failed.proof.get_invoice?.status, "Cancelled");
  assert.equal(failed.proof.get_payment?.status, "Failed");
  assert.equal(cancel.mock.callCount(), 1);
  assert.deepEqual(await payer(app), before);
  const retry = await create(app);
  await action(app, retry.id, "/pay-demo");
  t.mock.timers.tick(500);
  assert.equal((await action(app, retry.id, "/reconcile")).order.state, "SETTLED");
  assert.equal((await payer(app)).channel_id, before.channel_id);
});

test("a cancelled invoice waits for channel removal and payer failure, even if fnn retains the row", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, fiber } = start(t);
  const cancel = t.mock.method(fiber, "cancelInvoice");
  const { id } = await create(app);
  const { proof } = await action(app, id, "/pay-demo", "provider_reject");
  fiber.listChannels = async role => proof.list_channels[role] ?? [];
  fiber.getPayment = async () => proof.get_payment;
  t.mock.timers.tick(500);
  const waiting = await action(app, id, "/reconcile");
  assert.equal(waiting.proof.get_invoice?.status, "Cancelled");
  assert.equal(waiting.order.state, "CANCELLING");
  proof.get_payment!.status = "Failed";
  assert.equal((await action(app, id, "/reconcile")).order.state, "CANCELLING");
  const { merchant, payer } = proof.list_channels;
  merchant[0]!.received_tlc_balance = payer[0]!.offered_tlc_balance = "0x0";
  merchant[0]!.pending_tlcs[0]!.status = { Inbound: "RemoveAckConfirmed" };
  payer[0]!.pending_tlcs[0]!.status = { Outbound: "RemoveAckConfirmed" };
  assert.equal((await action(app, id, "/reconcile")).order.state, "CANCELLED");
  assert.equal(cancel.mock.callCount(), 1);
});

test("lost response → RECONCILING → fresh SQLite boot finds customIdentifier and settles once", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const dir = mkdtempSync(join(tmpdir(), "karto-test-"));
  const DB_PATH = join(dir, "orders.sqlite");
  const first = start(t, { DB_PATH });
  const submit = t.mock.method(first.provider, "submit");
  const issue = first.fiber.newInvoice;
  first.fiber.newInvoice = async params => {
    const reader = new DatabaseSync(DB_PATH, { readOnly: true });
    const secret = String(reader.prepare("SELECT preimage FROM orders").get()!.preimage);
    reader.close();
    assert.match(secret, /^0x[0-9a-f]{64}$/);
    assert.equal(params.payment_hash, "0x" + createHash("sha256").update(Buffer.from(secret.slice(2), "hex")).digest("hex"));
    assert.equal(params.hash_algorithm, "sha256");
    assert.equal("payment_preimage" in params, false);
    return issue(params);
  };
  const order = await create(first.app);
  const lost = await action(first.app, order.id, "/pay-demo", "ambiguous_timeout");
  assert.equal(lost.order.state, "RECONCILING");
  assert.equal(lost.transaction, null);
  assert.equal((await action(first.app, order.id, "/reconcile")).proof.get_invoice?.status, "Received");
  await first.app.close();
  t.mock.timers.tick(500);
  const fresh = start(t, { DB_PATH });
  t.after(() => rmSync(dir, { recursive: true }));
  const lookup = t.mock.method(fresh.provider, "findByIdentifier");
  const resubmit = t.mock.method(fresh.provider, "submit");
  const settle = t.mock.method(fresh.fiber, "settleInvoice");
  await fresh.app.ready();
  assert.deepEqual(lookup.mock.calls[0]?.arguments, [`karto-${order.id}`, lost.order.providerDeadline]);
  const recovered = await action(fresh.app, order.id, "");
  assert.equal(recovered.order.state, "SETTLED");
  assert.equal(recovered.transaction?.status, "SUCCESSFUL");
  assert.equal(recovered.proof.get_invoice?.status, "Paid");
  await Promise.all([action(fresh.app, order.id, "/reconcile"), action(fresh.app, order.id, "/reconcile")]);
  assert.equal(settle.mock.callCount(), 1);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(resubmit.mock.callCount(), 0);
});

test("delivery first reported at the provider deadline releases the hold without exposing the receipt", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, provider, fiber } = start(t, { PROVIDER_PENDING_MS: "100" });
  const settle = t.mock.method(fiber, "settleInvoice");
  provider.submit = async order => {
    t.mock.timers.tick(100);
    return { customIdentifier: order.customIdentifier!, transactionId: "late", status: "SUCCESSFUL", pins: ["fixture"] };
  };
  const result = await action(app, (await create(app)).id, "/pay-demo");
  assert.equal(result.order.state, "CANCELLED");
  assert.equal(result.order.review, "DELIVERED_LATE");
  assert.equal(result.proof.get_payment?.status, "Failed");
  assert.equal(result.transaction?.pins, undefined);
  assert.equal(settle.mock.callCount(), 0);
});

test("recovery retries an interrupted settlement without repeating the purchase", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, fiber, provider } = start(t);
  const submit = t.mock.method(provider, "submit");
  const settle = t.mock.method(fiber, "settleInvoice");
  settle.mock.mockImplementationOnce(async () => { throw Error("Request lost before delivery"); });
  const { id } = await create(app);
  await action(app, id, "/pay-demo");
  t.mock.timers.tick(500);
  assert.equal((await app.inject({ method: "POST", url: `/api/orders/${id}/reconcile` })).statusCode, 502);
  assert.equal((await action(app, id, "")).order.state, "SETTLING");
  assert.equal((await action(app, id, "/reconcile")).order.state, "SETTLED");
  assert.equal(submit.mock.callCount(), 1);
});

test("short merchant TLC margin cancels before dispatch despite a longer upstream lock", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, fiber, provider } = start(t, { FIBER_ROUTER: "true" });
  const submit = t.mock.method(provider, "submit");
  const order = await create(app);
  await fiber.sendPayment(order.invoice_address!); // External payment while the worker is offline
  t.mock.timers.tick(order.final_expiry_delta_ms - 15 * 60_000);
  const result = await action(app, order.id, "/reconcile");
  assert.equal(result.order.tlc_expiry_at! - Date.now(), 15 * 60_000);
  assert.equal(result.order.state, "CANCELLED");
  assert.equal(result.proof.get_invoice?.status, "Cancelled");
  assert.equal(BigInt((await payer(app)).offered_tlc_balance), 0n);
  assert.equal(submit.mock.callCount(), 0);
});
