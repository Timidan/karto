import type { Channel, FiberProof, Hex, OrderCheck } from "../../../shared/contract.ts";
import type { Config } from "../config.ts";
import type { Fiber } from "../fiber/rpc-client.ts";
import type { Snapshot } from "./store.ts";

// Fiber testnet public node identity, independent of its advertised addresses.
const bracer = "0291a6576bd5a94bd74b27080a48340875338fff9f6d6361fe6b8db8d0d1912fcc";

export function inbound(channels: Channel[], hash: Hex) {
  const matches = channels.flatMap(channel => channel.pending_tlcs.flatMap(tlc =>
    tlc.payment_hash === hash && "Inbound" in tlc.status && tlc.status.Inbound !== "RemoveAckConfirmed"
      ? [{ channel, amount: tlc.amount, expiry: tlc.expiry, status: tlc.status.Inbound }] : []));
  // Karto invoices disable MPP. Never guess between conflicting rows.
  return matches.length === 1 ? matches[0] : undefined;
}

export async function orderCheck(
  snap: Snapshot, proof: FiberProof, merchant_pubkey: string, preimage: Hex | null, fiber: Fiber, cfg: Config,
): Promise<OrderCheck> {
  const { merchant, payer } = proof.list_channels;
  const { payment_hash, invoice_address } = snap.order;
  const via = (c: Channel) => c.pubkey === bracer ? "bracer" :
    payer.some(p => p.channel_id === c.channel_id) ? "payer" : "other";
  const active = inbound(merchant, payment_hash);
  const hold = active ? {
    channel_id: active.channel.channel_id, via: via(active.channel),
    amount: active.amount, expiry: active.expiry, status: active.status,
  } as const : null;
  const channel = active?.channel ?? merchant.find(c => c.channel_id === snap.inboundChannelId);
  const lastHop = channel && via(channel);
  let route: OrderCheck["route"] = null;
  if (lastHop === "bracer") {
    route = { from: "outside", hops: ["Your node", "Bracer", "Karto"], fee: null };
  } else if (snap.hosted && proof.get_payment && (lastHop === "payer" || cfg.router ||
             (!channel && proof.get_payment.status === "Success"))) {
    const hops = cfg.router ? ["Test wallet", "Router", "Karto"] : ["Test wallet", "Karto"];
    route = { from: "demo", hops, fee: proof.get_payment.fee ?? null };
  } else if (lastHop === "payer" && cfg.live && !cfg.router && !snap.hosted) {
    // A forwarded TLC alone cannot identify its sender. Require the visitor's own payment record.
    const visitor = await fiber.getPayment(payment_hash, "visitor").catch(() => null);
    if (visitor?.payment_hash === payment_hash && (visitor.status === "Success" || visitor.status === "Inflight")) {
      route = { from: "visitor", hops: ["Visitor node", "Test wallet", "Karto"], fee: visitor.fee ?? null };
    }
  }
  const funding: OrderCheck["funding"] = [];
  if (cfg.live && cfg.currency === "Fibt") {
    for (const c of merchant) {
      // Packed CKB outpoint = 32-byte tx hash + 4-byte output index.
      if (typeof c.channel_outpoint !== "string" || !/^0x[0-9a-f]{72}$/i.test(c.channel_outpoint)) continue;
      const tx_hash = c.channel_outpoint.slice(0, 66) as Hex;
      const label = via(c) === "bracer" ? "Karto → Bracer, a public testnet router" : via(c) === "payer" ? "Test wallet → Karto" : "Karto channel";
      funding.push({ label, tx_hash, url: `https://testnet.explorer.nervos.org/transaction/${tx_hash}` });
    }
  }
  return { merchant_pubkey, invoice_address, preimage, hold, route, funding };
}
