import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Channel, FiberInvoice, Hex } from "../../../shared/contract.ts";
import type { Config } from "../config.ts";
import { hex, type Fiber } from "./rpc-client.ts";

interface Row {
  id: number;
  address: string;
  invoice: string;
  status: FiberInvoice["status"];
  expires: number;
  delta: number;
  deadline: number | null;
  amount: string;
  hash: Hex;
}

export function simClient(db: DatabaseSync, config: Config): Fiber {
  db.exec(`CREATE TABLE IF NOT EXISTS sim_invoices (
    id INTEGER PRIMARY KEY, hash TEXT UNIQUE, address TEXT UNIQUE, invoice TEXT,
    amount TEXT, status TEXT, expires INTEGER, delta INTEGER, deadline INTEGER
  )`);
  function lookup(hash: Hex) {
    const row = db.prepare("SELECT * FROM sim_invoices WHERE hash=?").get(hash) as unknown as Row;
    if (!row) throw Error("Unknown invoice");
    if (row.status === "Open" && row.expires <= Date.now()) row.status = "Expired";
    return row;
  }

  const capacity = BigInt(config.quoteUnits) * 10_000n;
  function channel(out: boolean, upstream: boolean): Channel {
    const rows = db.prepare("SELECT * FROM sim_invoices WHERE status IN ('Received','Paid')").all() as unknown as Row[];
    let held = 0n, paid = 0n;
    const pending: Channel["pending_tlcs"] = [];
    for (const row of rows) {
      if (row.status === "Paid") {
        paid += BigInt(row.amount);
        continue;
      }
      held += BigInt(row.amount);
      pending.push({
        id: hex(row.id), payment_hash: row.hash, amount: hex(BigInt(row.amount)),
        expiry: hex(row.deadline! + (upstream ? config.finalDelta : 0)),
        status: out ? { Outbound: "Committed" } : { Inbound: "Committed" },
      });
    }
    return {
      channel_id: upstream ? `0x${"ab".repeat(32)}` : `0x${"bc".repeat(32)}`,
      funding_udt_type_script: config.script ?? null,
      local_balance: hex(out ? capacity - paid : capacity + paid),
      remote_balance: hex(out ? capacity + paid : capacity - paid),
      offered_tlc_balance: hex(out ? held : 0n), received_tlc_balance: hex(out ? 0n : held),
      pending_tlcs: pending,
    };
  }

  return {
    async nodeInfo(role) { return { version: "0.10.1-sim", pubkey: `sim-${role}` }; },
    async listChannels(role) {
      if (role === "router") return [channel(false, true), channel(true, false)];
      return [channel(role === "payer", role === "payer" && config.router)];
    },
    async newInvoice(p) {
      if (p.hash_algorithm !== "sha256" || p.allow_mpp || "payment_preimage" in p) throw Error("Invalid hold");
      const now = Date.now();
      const invoice_address = `${p.currency.toLowerCase()}1sim${p.payment_hash.slice(2)}`;
      const invoice = {
        currency: p.currency, amount: p.amount,
        data: { payment_hash: p.payment_hash, timestamp: hex(now), attrs: [
          { expiry_time: p.expiry }, { final_htlc_minimum_expiry_delta: p.final_expiry_delta },
          { hash_algorithm: p.hash_algorithm }, ...(p.udt_type_script ? [{ udt_script: p.udt_type_script }] : []),
        ] },
      };
      db.prepare(`INSERT INTO sim_invoices(hash,address,invoice,amount,status,expires,delta)
        VALUES (?,?,?,?,'Open',?,?)`).run(p.payment_hash, invoice_address, JSON.stringify(invoice),
        BigInt(p.amount).toString(), now + Number(p.expiry) * 1000, Number(p.final_expiry_delta));
      return { invoice_address, invoice };
    },
    async getInvoice(hash) {
      const row = lookup(hash);
      return { invoice_address: row.address, invoice: JSON.parse(row.invoice), status: row.status };
    },
    async sendPayment(address) {
      const payer = channel(true, config.router);
      const available = BigInt(payer.local_balance) - BigInt(payer.offered_tlc_balance);
      const row = db.prepare("SELECT * FROM sim_invoices WHERE address=?").get(address) as unknown as Row;
      if (!row || BigInt(row.amount) > available) throw Error("Payment unavailable");
      const now = Date.now();
      if (!db.prepare(`UPDATE sim_invoices SET status='Received',deadline=?+delta
        WHERE address=? AND status='Open' AND expires>?`).run(now, address, now).changes) throw Error("Invoice not open");
    },
    async getPayment(payment_hash) {
      const row = lookup(payment_hash);
      if (!row.deadline) return null;
      return { payment_hash, status: row.status === "Received" ? "Inflight" : row.status === "Paid" ? "Success" : "Failed" };
    },
    async settleInvoice(hash, preimage) {
      const bytes = Buffer.from(preimage.slice(2), "hex");
      if (bytes.length !== 32 || "0x" + createHash("sha256").update(bytes).digest("hex") !== hash) {
        throw Error("Preimage mismatch");
      }
      // Store and settle atomically. A paid invoice can never be cancelled.
      if (!db.prepare(`UPDATE sim_invoices SET status='Paid' WHERE hash=? AND status='Received'
        AND deadline>?`).run(hash, Date.now()).changes) throw Error("Invoice cannot settle");
    },
    async cancelInvoice(hash) {
      if (!db.prepare(`UPDATE sim_invoices SET status='Cancelled' WHERE hash=? AND status IN ('Open','Received')`)
        .run(hash).changes) throw Error("Invoice cannot cancel");
    },
  };
}
