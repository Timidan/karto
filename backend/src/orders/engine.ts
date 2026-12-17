import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  CreateOrderRequest, CreateOrderResponse, FaultMode, FiberInvoice, Hex, Order, OrderDetail, Transaction,
} from "../../../shared/contract.ts";
import type { Config } from "../config.ts";
import { byNode, heldUntil, hex, type Fiber } from "../fiber/rpc-client.ts";
import { quote, Rejected, type FulfillmentProvider } from "../providers/provider.ts";
import { inbound, orderCheck } from "./check.ts";
import { RequestError, type Snapshot, type Store } from "./store.ts";

export function engine(cfg: Config, store: Store, fiber: Fiber, provider: FulfillmentProvider) {
  async function create(input: CreateOrderRequest): Promise<CreateOrderResponse> {
    const price = await quote(provider, input, cfg.quoteUnits);
    const id = randomUUID(), createdAt = Date.now();
    const secret = randomBytes(32);
    const payment_hash: Hex = `0x${createHash("sha256").update(secret).digest("hex")}`;
    const order: Order = {
      ...price, id, createdAt, state: "CREATING", payment_hash, currency: "NGN",
      asset: cfg.asset, customIdentifier: null, providerDeadline: null,
      invoice_address: null, invoice_expiry_at: createdAt + cfg.expiry * 1000,
      final_expiry_delta_ms: cfg.finalDelta, tlc_expiry_at: null,
    };
    const snap = store.insert(order, `0x${secret.toString("hex")}`);
    const result = await fiber.newInvoice({
      payment_hash, hash_algorithm: "sha256", currency: cfg.currency, amount: hex(BigInt(price.assetAmount)),
      expiry: hex(cfg.expiry), final_expiry_delta: hex(cfg.finalDelta), allow_mpp: false,
      ...(cfg.script && { udt_type_script: cfg.script }),
    });
    attachInvoice(snap, result);
    return { order, invoice_address: result.invoice_address, invoice_expiry_at: order.invoice_expiry_at,
      final_expiry_delta_ms: order.final_expiry_delta_ms, tlc_expiry_at: null };
  }

  function attachInvoice(snap: Snapshot, result: Omit<FiberInvoice, "status">) {
    const { order } = snap;
    const timestamp = Number(result.invoice.data.timestamp);
    if (result.invoice.data.payment_hash !== order.payment_hash || result.invoice.currency !== cfg.currency || !Number.isSafeInteger(timestamp)
      || BigInt(result.invoice.amount) !== BigInt(order.assetAmount) || !result.invoice_address) {
      throw Error("Invalid Fiber invoice");
    }
    order.invoice_expiry_at += timestamp - order.createdAt;
    order.invoice_address = result.invoice_address;
    store.save(snap, "OPEN", "Open · awaiting Fiber payment");
  }

  // These counters are per process and reset on restart. The IP window spans UTC midnight.
  const shannonsPerCkb = 100_000_000n;
  const perIp = 6;
  let calls: { ip: string; at: number }[] = [];
  let budgetDay = -1, spent = 0n;

  async function pay(id: string, fault: FaultMode, ip: string) {
    if (cfg.vtpass && fault !== "none") throw new RequestError(400, "Use the VTpass sandbox test account instead of faultMode");
    if (cfg.asset !== "CKB") throw new RequestError(400, "The test wallet only pays CKB. Pay this invoice from your own Fiber node.");
    const snap = store.read(id);
    const { order } = snap;
    const now = Date.now();
    if (order.state !== "OPEN" || !order.invoice_address || now >= order.invoice_expiry_at) {
      throw new RequestError(409, "Invoice is not open");
    }
    const price = BigInt(order.assetAmount);
    if (price > BigInt(cfg.demoMaxCkb) * shannonsPerCkb) {
      throw new RequestError(400, `The test wallet pays up to ${cfg.demoMaxCkb} CKB per order. Pick a smaller amount, or pay from your own Fiber node.`);
    }
    const cutoff = now - 10 * 60_000;
    calls = calls.filter(call => call.at > cutoff);
    const recent = calls.filter(call => call.ip === ip);
    if (recent.length >= perIp) {
      const minutes = Math.ceil((recent[0]!.at - cutoff) / 60_000);
      throw new RequestError(429, `The test wallet allows ${perIp} payments every 10 minutes. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}, or pay from your own Fiber node.`);
    }
    const day = Math.floor(now / 86_400_000);
    if (day !== budgetDay) { budgetDay = day; spent = 0n; }
    if (spent + price > BigInt(cfg.demoDailyCkb) * shannonsPerCkb) {
      throw new RequestError(429, "The test wallet has used today's budget. It resets at 00:00 UTC. You can still pay from your own Fiber node.");
    }

    // Reserve before the first await. Once PAYING is saved, even a cancellation counts.
    const call = { ip, at: now };
    calls.push(call);
    spent += price;
    try {
      if ((await fiber.getInvoice(order.payment_hash)).status !== "Open") {
        throw new RequestError(409, "Invoice is not open");
      }
      snap.fault = fault;
      snap.hosted = true;
      store.save(snap, "PAYING", "Hosted payer requested send_payment");
    } catch (error) {
      calls = calls.filter(entry => entry !== call);
      if (day === budgetDay) spent -= price;
      throw error;
    }
    await fiber.sendPayment(order.invoice_address);
    await reconcile(id);
    return perIp - recent.length - 1;
  }

  function delivered(snap: Snapshot) {
    return snap.transaction?.status === "SUCCESSFUL" && snap.transaction.customIdentifier === snap.order.customIdentifier;
  }

  async function observeTerminal(snap: Snapshot, invoice: FiberInvoice) {
    if (invoice.status === "Paid") {
      if (delivered(snap)) store.save(snap, "SETTLED", "Paid · Fiber settlement confirmed");
      else uncertain(snap, "Fiber reported Paid without matching delivery · review required");
    } else if (invoice.status === "Cancelled") {
      // fnn cancels the invoice before removing its TLC. A failed, acknowledged
      // removal still appears in pending_tlcs until another commitment.
      const { payment_hash } = snap.order;
      const [merchant, payer, router, payment] = await Promise.all([
        fiber.listChannels("merchant"),
        snap.hosted ? fiber.listChannels("payer") : [],
        snap.hosted && cfg.router ? fiber.listChannels("router") : [],
        snap.hosted ? fiber.getPayment(payment_hash) : null,
      ]);
      const removing = [...merchant, ...payer, ...router].some(channel => channel.pending_tlcs.some(tlc =>
        tlc.payment_hash === payment_hash &&
        ("Inbound" in tlc.status ? tlc.status.Inbound : tlc.status.Outbound) !== "RemoveAckConfirmed"));
      if (removing || (snap.hosted && payment?.status !== "Failed")) {
        if (snap.order.state !== "CANCELLING") store.save(snap, "CANCELLING", "Waiting for Fiber removal");
      } else {
        store.save(snap, "CANCELLED", snap.hosted
          ? "Cancelled · hold released" : "Cancelled · merchant hold released. Check your node.");
      }
    } else if (invoice.status === "Expired") store.save(snap, "EXPIRED", "Expired · invoice window closed");
    else return false;
    return true;
  }

  async function cancel(snap: Snapshot, reason?: string) {
    if (reason) store.save(snap, "CANCELLING", reason);
    const { payment_hash } = snap.order;
    await fiber.cancelInvoice(payment_hash);
    await observeTerminal(snap, await fiber.getInvoice(payment_hash));
  }

  async function settle(snap: Snapshot) {
    const { order } = snap;
    if (!delivered(snap) || snap.settleAccepted) return;
    const { id, payment_hash } = order;
    const latest = await fiber.getInvoice(payment_hash);
    if (await observeTerminal(snap, latest) || latest.status !== "Received") return;
    const deadline = heldUntil(await fiber.listChannels("merchant"), payment_hash, order.assetAmount);
    const retry = order.state === "SETTLING";
    if (deadline === null || deadline - Date.now() <= cfg.margin) {
      // A prior settle may already have disclosed the preimage. Never reverse that decision.
      if (retry) return;
      if ((deadline ?? order.tlc_expiry_at!) - Date.now() <= cfg.margin) {
        return cancel(snap, "Delivery confirmed after the safe window · Karto absorbs the cost");
      }
      return uncertain(snap, "SUCCESSFUL · safe TLC window unavailable, settlement withheld");
    }
    order.tlc_expiry_at = deadline;
    if (!retry) store.save(snap, "SETTLING", "SUCCESSFUL · requesting settle_invoice");
    const preimage = store.preimage(id);
    if (deadline - Date.now() <= cfg.margin) return; // A SQLite write may have waited for a lock.
    await fiber.settleInvoice(payment_hash, preimage);
    // Received may persist after fnn has accepted the preimage.
    snap.settleAccepted = true;
    store.save(snap, "SETTLING");
    await observeTerminal(snap, await fiber.getInvoice(payment_hash));
  }

  function uncertain(snap: Snapshot, message: string) {
    if (snap.order.state !== "RECONCILING" || snap.events.at(-1)?.message !== message) {
      store.save(snap, "RECONCILING", message);
    }
  }

  // Only unresolved holds need a wake-up between regular polling ticks.
  const wakeups = new Map<string, NodeJS.Timeout>();
  function clearWakeup(id: string) {
    clearTimeout(wakeups.get(id));
    wakeups.delete(id);
  }

  async function pending(snap: Snapshot) {
    const { id, providerDeadline } = snap.order;
    const remaining = providerDeadline! - Date.now();
    if (remaining <= 0) {
      clearWakeup(id);
      snap.order.review = "PENDING";
      return cancel(snap, "Provider still pending · releasing hold and parking for review");
    }
    uncertain(snap, "Provider pending · checking existing transaction");
    if (!wakeups.has(id)) {
      wakeups.set(id, setTimeout(() => {
        wakeups.delete(id);
        void reconcile(id).catch(() => console.warn("Karto release pending", id.slice(0, 8)));
      }, remaining).unref());
    }
  }

  // Only an explicit reconcile revisits a parked order. A late delivery never charges the buyer.
  async function review(snap: Snapshot) {
    const tx = await provider.findByIdentifier(snap.order.customIdentifier!);
    if (!tx || tx === "NOT_FOUND" || tx.customIdentifier !== snap.order.customIdentifier ||
        (tx.status !== "SUCCESSFUL" && tx.status !== "REFUNDED")) return;
    snap.transaction = tx;
    const delivered = tx.status === "SUCCESSFUL";
    snap.order.review = delivered ? "DELIVERED_LATE" : "REFUNDED";
    store.save(snap, "CANCELLED", delivered
      ? "Late provider delivery · Karto absorbs the cost" : "Provider confirmed refund after release");
  }

  async function advance(id: string) {
    const snap = store.read(id);
    const { order } = snap;
    if (order.state === "CANCELLED" && order.review === "PENDING") return review(snap);
    if (["SETTLED", "CANCELLED", "EXPIRED"].includes(order.state)) return;
    if (order.state === "CREATING" && Date.now() >= order.invoice_expiry_at) {
      return store.save(snap, "EXPIRED", "Expired · invoice was never issued to the buyer");
    }
    const invoice = await fiber.getInvoice(order.payment_hash);
    if (order.state === "CREATING") attachInvoice(snap, invoice);
    if (await observeTerminal(snap, invoice) || invoice.status !== "Received") return;
    // Recover only the saved decision, never a new purchase or an opposite decision.
    if (order.state === "CANCELLING") return cancel(snap);
    if (order.state === "SETTLING") return settle(snap);

    let tx: Transaction | null = snap.transaction;
    const first = order.state === "PAYING" || order.state === "OPEN";
    if (first) {
      const channels = await fiber.listChannels("merchant");
      const deadline = heldUntil(channels, order.payment_hash, order.assetAmount);
      if (deadline === null) return; // wait for a committed, matching final hop
      snap.inboundChannelId = inbound(channels, order.payment_hash)?.channel.channel_id;
      order.tlc_expiry_at = deadline;
      if (deadline - Date.now() <= cfg.margin) {
        return cancel(snap, "Received · insufficient safe TLC time, no top-up submitted");
      }
      const now = Date.now();
      // VTpass requires YYYYMMDDHHmm in Lagos (UTC+1), including when an invoice crosses midnight.
      const prefix = new Date(now + 3_600_000).toISOString().slice(0, 16).replace(/\D/g, "");
      order.customIdentifier = cfg.vtpass ? prefix + randomBytes(8).toString("hex") : `karto-${id}`;
      order.providerDeadline = Math.min(now + cfg.pendingMs, deadline - cfg.margin);
      store.save(snap, "FULFILLING", "Received · dispatching payment");
    }

    if (!tx || tx.status === "PROCESSING") {
      const end = order.providerDeadline!;
      if (Date.now() >= end) return pending(snap);
      try {
        if (first) {
          tx = await provider.submit(order, snap.fault, end);
          // A timeout or restart can leave pay in flight. A later lookup cannot prove it finished.
          snap.payAnswered = !!tx.code;
        } else {
          const found = tx ? await provider.status(tx, end)
            : await provider.findByIdentifier(order.customIdentifier!, end);
          if (found === "NOT_FOUND") {
            if (!snap.payAnswered) return pending(snap);
            clearWakeup(id);
            snap.transaction = null;
            return cancel(snap, "Provider confirmed no transaction for this request ID");
          }
          tx = found;
        }
      } catch (error) {
        if (first && error instanceof Rejected) return cancel(snap, error.message);
        return pending(snap);
      }
      if (!tx || tx.customIdentifier !== order.customIdentifier ||
          !["PROCESSING", "SUCCESSFUL", "REFUNDED"].includes(tx.status)) return pending(snap);
      // A response can finish parsing after the HTTP timeout or the TLC safety cutoff.
      if (tx.status === "SUCCESSFUL" && Date.now() >= end) {
        clearWakeup(id);
        snap.transaction = tx;
        order.review = "DELIVERED_LATE";
        return cancel(snap, "Late provider delivery · Karto absorbs the cost");
      }
      if (snap.transaction?.status !== tx.status || snap.transaction.code !== tx.code) {
        snap.transaction = tx;
        store.save(snap, order.state, `Provider ${tx.status}${tx.code ? " · " + tx.code : ""}`);
      }
    }
    if (tx.status === "PROCESSING") return pending(snap);
    clearWakeup(id);
    if (tx.status === "REFUNDED") return cancel(snap, "REFUNDED · requesting cancel_invoice");
    return settle(snap);
  }

  // The HTTP trigger and the recovery worker share one in-flight lookup per order.
  const running = new Map<string, Promise<void>>();
  function reconcile(id: string) {
    const task = running.get(id);
    if (task) return task;
    const next = advance(id).finally(() => running.delete(id));
    running.set(id, next);
    return next;
  }
  async function recover() {
    await Promise.all(store.active().map(async id => {
      try { await reconcile(id); }
      catch { console.warn("Karto reconciliation pending", id.slice(0, 8)); }
    }));
  }
  async function detail(id: string): Promise<OrderDetail> {
    const snap = store.read(id);
    const { order, events, transaction, hosted } = snap;
    const [get_invoice, get_payment, list_channels, merchant] = await Promise.all([
      fiber.getInvoice(order.payment_hash),
      hosted ? fiber.getPayment(order.payment_hash).catch(() => null) : null,
      byNode(cfg.router, role => fiber.listChannels(role)),
      fiber.nodeInfo("merchant"),
    ]);
    const receipt = !transaction || order.state === "SETTLED" ? transaction : {
      status: transaction.status, code: transaction.code,
      transactionId: transaction.transactionId, customIdentifier: transaction.customIdentifier,
    };
    const proof = { get_invoice, get_payment, list_channels };
    const preimage = order.state === "SETTLED" && get_invoice.status === "Paid" &&
      get_invoice.invoice.data.payment_hash === order.payment_hash && get_invoice.invoice_address === order.invoice_address
      ? store.preimage(id) : null;
    const check = await orderCheck(snap, proof, merchant.pubkey, preimage, fiber, cfg);
    return { order, events, transaction: receipt, proof, check };
  }
  async function close() {
    await Promise.allSettled(running.values());
    for (const id of wakeups.keys()) clearWakeup(id);
  }
  return { create, pay, reconcile, recover, detail, close };
}
