import type { ByNode, Channel, FiberInvoice, FiberPayment, HealthResponse, Hex } from "../../../shared/contract.ts";
import type { Config, Script } from "../config.ts";

type Role = keyof ByNode<unknown>;
type NodeInfo = HealthResponse["nodes"]["payer"];
export const hex = (value: bigint | number): Hex => `0x${value.toString(16)}`;

export interface InvoiceParams {
  amount: Hex;
  currency: Config["currency"];
  payment_hash: Hex;
  hash_algorithm: "sha256";
  expiry: Hex;
  final_expiry_delta: Hex;
  allow_mpp: false;
  udt_type_script?: Script;
}
export interface Fiber {
  nodeInfo(role: Role): Promise<NodeInfo>;
  listChannels(role: Role): Promise<Channel[]>;
  newInvoice(params: InvoiceParams): Promise<Omit<FiberInvoice, "status">>;
  getInvoice(hash: Hex): Promise<FiberInvoice>;
  sendPayment(invoice: string): Promise<void>;
  getPayment(hash: Hex, from?: "payer" | "visitor"): Promise<FiberPayment | null>;
  settleInvoice(hash: Hex, preimage: Hex): Promise<void>;
  cancelInvoice(hash: Hex): Promise<void>;
}

export async function byNode<T>(router: boolean, read: (role: Role) => Promise<T>): Promise<ByNode<T>> {
  const [merchant, payer, hop] = await Promise.all([
    read("merchant"), read("payer"), router ? read("router") : undefined,
  ]);
  return { merchant, payer, ...(hop === undefined ? {} : { router: hop }) };
}

// Only the final hop can establish the actual hold deadline. Never substitute
// the invoice's initiation window or a router's longer upstream lock.
export function heldUntil(channels: Channel[], hash: Hex, amount: string): number | null {
  const ttls = channels.flatMap(c => c.pending_tlcs)
    .filter(t => t.payment_hash === hash && "Inbound" in t.status && t.status.Inbound === "Committed")
    .filter(t => BigInt(t.amount) >= BigInt(amount)) // Karto invoices disable multipart payments.
    .map(t => Number(t.expiry));
  const deadline = Math.min(...ttls);
  return Number.isSafeInteger(deadline) ? deadline : null;
}

const ports = { merchant: 8237, payer: 8247, router: 8257 };
export function rpcClient(): Fiber {
  let seq = 0;
  async function call<T>(role: Role, method: string, param?: object): Promise<T> {
    const id = ++seq;
    const response = await fetch(`http://127.0.0.1:${ports[role]}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: param ? [param] : [] }),
      signal: AbortSignal.timeout(8000), redirect: "error",
    });
    if (!response.ok) throw Error(`Fiber ${method} HTTP ${response.status}`);
    const data = await response.json() as { id: number; error?: unknown; result: T };
    if (data.id !== id || data.error || !("result" in data)) throw Error(`Fiber ${method} failed`);
    return data.result;
  }
  return {
    async nodeInfo(role) {
      const { version, pubkey } = await call<NodeInfo>(role, "node_info");
      return { version, pubkey };
    },
    async listChannels(role) {
      return (await call<{ channels: Channel[] }>(role, "list_channels", {})).channels;
    },
    newInvoice: params => call("merchant", "new_invoice", params),
    async getInvoice(payment_hash) {
      const { invoice_address, invoice, status } = await call<FiberInvoice>("merchant", "get_invoice", { payment_hash });
      if (invoice.data.payment_hash !== payment_hash) throw Error("Fiber invoice mismatch");
      return { invoice_address, invoice, status };
    },
    async sendPayment(invoice) { await call("payer", "send_payment", { invoice }); },
    async getPayment(payment_hash, from = "payer") {
      // Port 8257 belongs to the visitor in the hosted three-node topology.
      const payment = await call<FiberPayment>(from === "visitor" ? "router" : "payer", "get_payment", { payment_hash });
      if (payment.payment_hash !== payment_hash) throw Error("Fiber payment mismatch");
      // Never forward the learned preimage or arbitrary custom records.
      const { status, created_at, last_updated_at, fee, failed_error } = payment;
      return { payment_hash, status, created_at, last_updated_at, fee, failed_error };
    },
    async settleInvoice(payment_hash, payment_preimage) {
      await call("merchant", "settle_invoice", { payment_hash, payment_preimage });
    },
    async cancelInvoice(payment_hash) {
      await call("merchant", "cancel_invoice", { payment_hash });
    },
  };
}
