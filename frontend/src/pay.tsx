import { useEffect, useMemo, useState } from "react";
import { Copy } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { renderSVG } from "uqr";
import type { CreateOrderResponse, FaultMode, HealthResponse, OrderDetail } from "./api.ts";
import { api, ckb, mine, spendable } from "./api.ts";
import { ckbText, naira, prettyAccount } from "./format.ts";
import type { Pick } from "./topup.tsx";
import { buzz } from "./headsup.tsx";
import { Ckb, copy, Sheet, Track } from "./ui.tsx";

type Method = "demo" | "node";

export function PaySheet({ pick: open, health, onClose, onPaid }: {
  pick: Pick | null; health: HealthResponse | null; onClose: () => void; onPaid: (id: string, snapshot?: OrderDetail) => void;
}) {
  // The sheet keeps showing the last order while it slides away, instead of an empty "Pay 0 CKB".
  const [pick, setLast] = useState(open);
  if (open && open !== pick) setLast(open);
  const [created, setCreated] = useState<CreateOrderResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<Method>("demo");
  const [fault, setFault] = useState<FaultMode>("none");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  // Opening the sheet asks Karto for a hold invoice; closing it leaves the unpaid invoice to expire.
  useEffect(() => {
    if (!open) return;
    setCreated(null); setError(null); setFault("none"); setMethod("demo");
    let live = true;
    api.create({ country: open.country, category: open.category, productId: open.product.id, billersCode: open.billersCode,
      phone: open.phone, variationCode: open.variation?.code, amount: open.amount, extras: open.extras })
      .then(r => live && setCreated(r))
      .catch(e => live && setError(e.message));
    return () => { live = false; };
  }, [open]);

  // Paying from another node: watch the invoice until Fiber reports the payment.
  useEffect(() => {
    if (!open || !created || method !== "node") return;
    setNow(Date.now());
    const t = setInterval(async () => {
      setNow(Date.now());
      const d = await api.order(created.order.id).catch(() => null);
      if (d && d.order.state !== "OPEN") paid(d.order.id, d);
    }, 1000);
    return () => clearInterval(t);
  }, [open, created, method, onPaid]);

  // History lists an order once money moved, not every invoice that was opened and closed.
  const paid = (id: string, d?: OrderDetail) => { mine.add(id); onPaid(id, d); };
  const sim = health?.fiberMode === "fiber_sim";
  const wallet = health ? spendable(health.channels.payer) : null;
  // The invoice's own amount is the price; the form's figure is only a preview.
  const price = created ? ckb(created.order.assetAmount) : pick ? ckb(pick.assetAmount) : 0;
  const qr = useMemo(() => created ? renderSVG(created.invoice_address, { border: 1, whiteColor: "#f2f2f2", blackColor: "#0c0c0c" }) : "", [created]);

  async function payDemo() {
    if (!created) return;
    buzz(15);
    setBusy(true);
    const id = created.order.id;
    // Limits are checked before Fiber is touched, so a refusal returns at once. Anything slower is the payment
    // itself: open the order page now so the hold, the provider's answer and the settle play out there.
    const call = api.payDemo(id, fault);
    const quick = await Promise.race([call.catch((e: Error) => e), new Promise<null>(r => setTimeout(() => r(null), 1200))]);
    setBusy(false);
    if (quick instanceof Error) { setError(quick.message); return; }
    call.catch(() => {}); // the order page shows how it ended
    paid(id, quick ?? undefined);
  }

  const total = pick && naira(created?.order.amount ?? pick.totalNGN);
  const what = pick && [pick.what, pick.product.name, prettyAccount(pick.billersCode), total !== pick.what && total].filter(Boolean).join(" · ");
  // A phone clock a few seconds behind Karto's must not show more time than the invoice has.
  const left = created ? Math.max(0, Math.round(Math.min(created.invoice_expiry_at - now, created.invoice_expiry_at - created.order.createdAt) / 1000)) : 0;

  return (
    <Sheet open={!!open} onOpenChange={o => !o && onClose()} title={`Pay ${ckbText(price)}`}>
      <p className="muted">{what}</p>
      <Track label="Pay with" value={method} onChange={setMethod}
        options={[{ value: "demo", label: "Test wallet" }, { value: "node", label: "Your Fiber node" }]} />

      {method === "demo" ? (
        <div className="pay-demo">
          <div className="kv"><span className="muted">Karto's testnet CKB</span>{wallet === null ? <span className="skeleton" style={{ width: 90, height: 18 }} /> : <Ckb value={wallet} />}</div>
          <p className="muted small">Fiber holds the payment until {pick?.product.name ?? "the provider"} confirms.</p>
          {health?.providerMode === "provider_sim" && (
            <fieldset className="demo-panel">
              <legend>{pick?.product.name ?? "The provider"}'s answer</legend>
              <Track label="Carrier answer" value={fault} onChange={setFault} options={[
                { value: "none", label: "Delivers" },
                { value: "provider_reject", label: "Refuses" },
                { value: "ambiguous_timeout", label: "Reply lost" },
              ]} />
            </fieldset>
          )}
          {error && <p className="field-error" role="alert">{error}</p>}
          <motion.button className="btn btn-primary wide pay-go" disabled={!created || busy} data-loading={busy} whileTap={{ scale: 0.97 }} onClick={payDemo}>
            {busy && <motion.span className="sweep" aria-hidden initial={{ width: "0%" }} animate={{ width: "92%" }} transition={{ duration: 2.4, ease: [0.1, 0.7, 0.2, 1] }} />}
            <span className="pay-go-label">{busy ? "Paying…" : created ? `Pay ${ckbText(price)}` : "Preparing the invoice"}</span>
          </motion.button>
        </div>
      ) : (
        <div className="pay-node">
          {sim ? (
            <p className="notice">This server runs a Fiber simulator, so an outside node can't pay this invoice. Use the test wallet instead.</p>
          ) : created ? (
            <>
              <div className="qr" aria-label="Fiber invoice QR code" role="img" dangerouslySetInnerHTML={{ __html: qr }} />
              <button type="button" className="invoice" onClick={() => copy(created.invoice_address, "Invoice")}>
                <span className="mono">{created.invoice_address.slice(0, 14)}…{created.invoice_address.slice(-10)}</span>
                <Copy size={18} aria-hidden />
              </button>
              <p className="muted small">Your node needs a channel to Bracer, the public testnet router Karto's shop node uses.</p>
              <p className="muted small" aria-live="polite">Waiting for your payment · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
            </>
          ) : <span className="skeleton" style={{ width: 220, height: 220 }} />}
          {error && <p className="field-error" role="alert">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}
