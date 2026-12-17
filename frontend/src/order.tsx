import { Children, useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import { ArrowCounterClockwise, ArrowSquareOut, ArrowUUpLeft, CaretRight, Copy, DeviceMobile, LockSimple, Storefront, Wallet, XCircle } from "@phosphor-icons/react";
import type { Order, OrderDetail, OrderEvent, OrderState, Transaction } from "./api.ts";
import { api, ckb, isEnded, mine } from "./api.ts";
import { checkInvoice } from "../../shared/invoice-check.ts";
import { brandOf, ckbText, orderWhat, prettyAccount } from "./format.ts";
import { buzz } from "./headsup.tsx";
import { Ckb, copy, DrawnCheck, ProductMark, SNAP, Swap } from "./ui.tsx";

const DWELL = 800; // each reported event stays on screen at least this long, so a fast order is still readable
const LAND = 600;
const FLIGHT = { type: "spring", stiffness: 230, damping: 24 } as const; // slow enough to follow the step to its station, small overshoot on landing // a finished row shows its result this long before it flies to its station

type Key = "pay" | "hold" | "topup" | "collect";
type Status = "todo" | "doing" | "done" | "fail";
type Row = { key: Key; status: Status; icon: React.ReactNode; title: string; sub: string; word: string };

export function OrderView({ id, snapshot, onAgain }: {
  id: string; snapshot?: OrderDetail; onAgain: (o: Order) => void;
}) {
  const [detail, setDetail] = useState<OrderDetail | undefined>(snapshot);
  const [shown, setShown] = useState(snapshot ? 1 : Infinity); // replay only an order paid just now
  const [landed, setLanded] = useState<Set<Key>>(new Set());
  const baseline = useRef<Set<Key> | null>(snapshot ? new Set() : null); // rows already finished when opened from history
  const [checking, setChecking] = useState(false);
  const flight = useId();

  useEffect(() => {
    let live = true;
    const tick = async () => {
      const d = await api.order(id).catch(() => null);
      if (!live) return;
      if (d) setDetail(d);
      if (!d || !isEnded(d.order)) setTimeout(tick, d?.order.state === "RECONCILING" ? 2000 : 700);
    };
    tick();
    return () => { live = false; };
  }, [id]);

  const events = (detail?.events ?? []).filter(e => e.state !== "CREATING");
  useEffect(() => {
    if (shown >= events.length) return;
    const t = setTimeout(() => setShown(s => s + 1), DWELL);
    return () => clearTimeout(t);
  }, [shown, events.length]);

  const order = detail?.order;
  const visible = events.slice(0, Math.min(shown, events.length));
  const caughtUp = visible.length === events.length;
  const ended = !!order && caughtUp && isEnded(order);
  // Paid from the buyer's own node: Karto can only vouch for its own side letting go.
  const external = !detail?.proof.get_payment;
  const rows = order ? flow(visible, order, external) : [];
  useEffect(() => { if (ended) mine.unwatch(id); }, [ended, id]);
  if (order && baseline.current === null) baseline.current = new Set(rows.filter(r => r.status === "done" || r.status === "fail").map(r => r.key));
  const isLanded = (k: Key) => baseline.current?.has(k) || landed.has(k);
  const showReceipt = ended && rows.every(r => r.status === "todo" || isLanded(r.key));
  const fresh = !baseline.current?.size; // watched live, not reopened finished
  const receiptRef = useRef<HTMLElement>(null);
  const reduce = useReducedMotion();
  // A receipt that lands while you watch scrolls itself into view, so its button is never left below the fold.
  useEffect(() => {
    if (showReceipt && fresh) setTimeout(() => receiptRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" }), 350);
  }, [showReceipt, fresh, reduce]);

  // A finished row holds its result for a beat, then flies to where it happened.
  const finished = rows.filter(r => (r.status === "done" || r.status === "fail") && !isLanded(r.key)).map(r => r.key).join();
  useEffect(() => {
    if (!finished) return;
    buzz(10);
    const t = setTimeout(() => setLanded(s => new Set([...s, ...(finished.split(",") as Key[])])), LAND);
    return () => clearTimeout(t);
  }, [finished]);

  if (!detail || !order) return <div className="order"><span className="skeleton" style={{ width: "100%", height: 200 }} /></div>;
  const { transaction } = detail;
  const brandKey = brandOf(order.serviceID, order.productName);
  const brand = order.productName;
  const what = orderWhat(order);
  const account = prettyAccount(order.billersCode);
  const mark = (size: number) => <ProductMark brand={brandKey} name={brand} size={size} />;
  const price = ckb(order.assetAmount);
  const by = Object.fromEntries(rows.map(r => [r.key, r])) as Record<Key, Row>;
  const released = by.collect.title.startsWith("Fiber releases");
  const delivered = by.topup.status === "done";

  // Where the money and the airtime are, from what the server has reported so far.
  const moneyAt = by.collect.status === "done" ? (released ? 0 : 100) : by.hold.status === "done" ? 50 : 0;
  const airtimeAt = delivered ? 100 : by.topup.status === "doing" ? 50 : 0;
  const reconciling = order.state === "RECONCILING" && caughtUp;
  const title = headline(rows, facts(visible, order), brand, external);
  const chip = (k: Key) => isLanded(k) && <Chip key={k} layoutId={`${flight}-${k}`} row={by[k]} />;

  async function checkNow() {
    setChecking(true);
    try { setDetail(await api.reconcile(order!.id)); } catch { /* the next poll shows the state */ }
    finally { setChecking(false); }
  }

  return (
    <div className="order">

      <h1 className="order-title" aria-live="polite"><Swap k={title}>{title}</Swap></h1>
      <p className="muted">{what} · {brand} · {account} · {ckbText(price)}</p>

      <div className="lanes">
        <div className="lane" aria-label="Payment">
          <Station at={0} label="You">{chip("pay")}{released && chip("collect")}</Station>
          <Station at={50} label="Fiber">{chip("hold")}</Station>
          <Station at={100} label="Karto">{!released && chip("collect")}</Station>
          <Token at={moneyAt} tone={moneyAt === 50 ? "held" : undefined}>
            {moneyAt === 50 && <LockSimple size={12} weight="bold" aria-hidden />}{ckbText(price)}
          </Token>
        </div>
        <div className="lane" aria-label="Delivery">
          <Station at={0} label={brand}>{by.topup.status === "fail" && isLanded("topup") ? chip("topup") : mark(30)}</Station>
          <Station at={100} label={account}>{delivered && chip("topup")}</Station>
          {by.topup.status !== "todo" && <Token from={fresh ? 0 : undefined} at={airtimeAt} tone={by.topup.status === "fail" ? "fail" : undefined}>{by.topup.status === "fail" ? by.topup.word : what}</Token>}
        </div>
      </div>

      <motion.ol className="flow" layout transition={SNAP}>
        <AnimatePresence initial={false} mode="popLayout">
          {rows.filter(r => !isLanded(r.key) && !(ended && r.status === "todo")).map(r => (
            <motion.li key={r.key} layout className="step" data-status={r.status} transition={SNAP}
              initial={{ opacity: 0, y: 12, clipPath: "inset(0% 0% 0% 0% round 14px)" }} animate={{ opacity: 1, y: 0, clipPath: "inset(0% 0% 0% 0% round 14px)" }}
              exit={{ clipPath: "inset(0% 85% 0% 0% round 14px)", opacity: 0, transition: { duration: 0.26, ease: [0.4, 0, 1, 1], opacity: { delay: 0.14, duration: 0.12 } } }}>
              {r.status === "doing" && <motion.span className="sweep" aria-hidden initial={{ width: "0%" }} animate={{ width: "88%" }} transition={{ duration: 9, ease: [0.1, 0.7, 0.2, 1] }} />}
              <motion.span layoutId={`${flight}-${r.key}`} className="step-icon" style={{ borderRadius: 12 }} transition={SNAP}>{r.icon}</motion.span>
              <span className="step-text">
                <span className="step-title">{r.title}</span>
                <span className="step-sub"><Swap k={r.sub}>{r.sub}</Swap></span>
              </span>
              {reconciling && r.status === "doing" ? (
                <button className="step-action" onClick={checkNow} disabled={checking}>
                  {checking ? <span className="spinner" aria-hidden /> : <ArrowCounterClockwise size={14} aria-hidden />} Check now
                </button>
              ) : (
                <span className="step-word"><Swap k={r.status + r.word}>{r.status === "done" && <DrawnCheck size={16} />}{r.word}</Swap></span>
              )}
            </motion.li>
          ))}
        </AnimatePresence>
      </motion.ol>

      <AnimatePresence>
        {showReceipt && (
          <motion.section key="receipt" ref={receiptRef} className={`receipt receipt-${order.state.toLowerCase()}`} aria-label="Receipt"
            initial={fresh ? { opacity: 0, y: 28, scale: 0.97 } : false} animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 300, damping: 26, delay: 0.18 }}>
            <div className="receipt-head">
              {mark(40)}
              <div>
                <div className="receipt-what">{what}</div>
                <div className="muted">{brand} · {account}</div>
              </div>
            </div>
            {order.state === "SETTLED" && <Codes tx={transaction} />}
            {order.review && <p className="muted small">{REVIEW[order.review](brand)}</p>}
            <dl className="rows">
              {order.state === "SETTLED" && <><dt>Paid</dt><dd>{ckbText(price)} over Fiber</dd></>}
              {order.state === "CANCELLED" && <><dt>Charged</dt><dd>Nothing</dd>{external ? <><dt>Hold</dt><dd>Not collected. Check your node</dd></> : <><dt>Hold released</dt><dd>{ckbText(price)} back</dd></>}</>}
              {order.state === "EXPIRED" && <><dt>Charged</dt><dd>Nothing</dd></>}
              {order.state === "SETTLED" && transaction?.units && <><dt>Units</dt><dd>{transaction.units}</dd></>}
              {transaction && <><dt>Provider reference</dt><dd className="mono">{transaction.transactionId}</dd></>}
              <dt>Karto reference</dt><dd className="mono">{order.id.slice(0, 8)}</dd>
              <dt>Time</dt><dd>{new Date(order.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short" })}</dd>
            </dl>
            <motion.button className="btn btn-primary wide" whileTap={{ scale: 0.97 }} onClick={() => onAgain(order)}>
              {order.state === "SETTLED" ? "Send again" : "Try again"}
            </motion.button>
          </motion.section>
        )}
      </AnimatePresence>

      <CheckPanel detail={detail} />
    </div>
  );
}

const hex = (h: string) => Uint8Array.from((h.replace(/^0x/, "").match(/../g) ?? []).map(b => parseInt(b, 16)));
async function sha256(h: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", hex(h)));
  return `0x${Array.from(d, b => b.toString(16).padStart(2, "0")).join("")}`;
}
const short = (h: string) => `${h.slice(2, 8)}…${h.slice(-6)}`;
const TX_WORD: Record<Transaction["status"], string> = { PROCESSING: "Still processing", SUCCESSFUL: "Delivered", REFUNDED: "Failed" };

/** What a buyer or judge can check without trusting Karto's word: the signed invoice, this order's own hold, the secret, the chain. */
function CheckPanel({ detail }: { detail: OrderDetail }) {
  const { order, check, transaction, proof } = detail;
  const simulated = !!check.invoice_address?.includes("1sim"); // the local simulator issues unsigned stand-ins
  const invoice = useMemo(() => {
    if (!check.invoice_address) return null;
    if (simulated) return { payment_hash: order.payment_hash, amount: `0x${BigInt(order.assetAmount).toString(16)}`, signedBy: false };
    try { return checkInvoice(check.invoice_address, check.merchant_pubkey); } catch { return "bad" as const; }
  }, [check.invoice_address, check.merchant_pubkey, simulated, order.payment_hash, order.assetAmount]);
  const [match, setMatch] = useState<boolean | null>(null);
  useEffect(() => {
    if (!check.preimage || !invoice || invoice === "bad") return;
    let live = true;
    sha256(check.preimage).then(h => live && setMatch(h === invoice.payment_hash.toLowerCase())).catch(() => live && setMatch(false));
    return () => { live = false; };
  }, [check.preimage, invoice]);

  const signed = invoice && invoice !== "bad" && invoice.signedBy && BigInt(invoice.amount) === BigInt(order.assetAmount);
  const ended = isEnded(order);
  const summary = order.state === "SETTLED" ? (match ? (simulated ? "Secret matches" : "Signed · secret matches") : match === false ? "Secret doesn't match" : "Checking…")
    : simulated ? "Simulated" : signed ? "Signed by Karto" : invoice ? "Signature doesn't match" : "";

  return (
    <details className="proof">
      <summary><CaretRight size={14} aria-hidden />Check it yourself<span className="proof-word">{summary}</span></summary>
      <dl className="rows">
        <dt>Invoice</dt>
        <dd>{!invoice ? "Not issued" : simulated ? "Simulated, not signed" : signed ? <>Signed by Karto's shop node for {ckbText(ckb(invoice.amount))}</> : "Signature or amount doesn't match"}</dd>
        <dt>Payment hash</dt>
        <dd><button className="copyable mono" onClick={() => copy(order.payment_hash, "Payment hash")}>{short(order.payment_hash)} <Copy size={14} aria-hidden /></button></dd>
        <dt>This order's hold</dt>
        <dd>{check.hold
          ? <><Ckb value={ckb(check.hold.amount)} /> on the {check.hold.via === "other" ? "incoming" : check.hold.via === "bracer" ? "Bracer" : "payer"} channel, until {new Date(Number(BigInt(check.hold.expiry))).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" })}</>
          : ended ? (order.state === "SETTLED" ? "Collected" : "Released") : proof.get_invoice?.status === "Open" ? "Not paid yet" : "None"}</dd>
        {heldFor(detail.events) && <><dt>Held for</dt><dd>{heldFor(detail.events)}</dd></>}
        {check.route && <><dt>Route</dt><dd>{check.route.hops.join(" → ")}{check.route.fee && BigInt(check.route.fee) > 0n && <> · fee {ckbText(ckb(check.route.fee))}</>}</dd></>}
        <dt>VTpass answered</dt>
        <dd>{transaction ? <>{TX_WORD[transaction.status]}{transaction.code && <span className="mono"> · {transaction.code}</span>}</> : "Nothing sent"}</dd>
        <dt>Secret</dt>
        <dd>{order.state === "SETTLED" && check.preimage
          ? <span className="secret">
              <button className="copyable mono" onClick={() => copy(check.preimage!, "Secret")}>{short(check.preimage)} <Copy size={14} aria-hidden /></button>
              <span>{match === null ? "Hashing…" : match ? <><DrawnCheck size={14} /> SHA-256 matches the invoice</> : "SHA-256 doesn't match the invoice"}</span>
            </span>
          : ended ? "Never revealed, so Karto can't collect" : "Revealed only when Karto collects"}</dd>
        {check.funding.length > 0 && <><dt>Channels on CKB</dt>
          <dd className="links">{check.funding.map(f => <a key={f.tx_hash} href={f.url} target="_blank" rel="noreferrer">{f.label} <ArrowSquareOut size={14} aria-hidden /></a>)}</dd></>}
      </dl>
    </details>
  );
}

const REVIEW: Record<NonNullable<Order["review"]>, (brand: string) => string> = {
  PENDING: brand => `${brand} had not confirmed when the hold ran out, so Karto released the hold. If it still arrives, Karto covers it.`,
  DELIVERED_LATE: brand => `${brand} delivered after the hold was released. Karto covered it; you paid nothing.`,
  REFUNDED: brand => `${brand} refunded the purchase after the hold was released. Nothing was charged.`,
};

/** What the reported states say so far. Nothing ahead of the server is treated as done. */
function facts(visible: OrderEvent[], o: Order) {
  const reached = (...s: OrderState[]) => visible.some(e => s.includes(e.state));
  const dispatched = reached("FULFILLING", "RECONCILING");
  const deciding = reached("CANCELLING", "CANCELLED");
  const delivered = reached("SETTLING", "SETTLED");
  const deadline = deciding && dispatched && !!o.review;
  return {
    reached, delivered, deadline,
    paid: reached("PAYING", "FULFILLING", "RECONCILING", "SETTLING", "SETTLED", "CANCELLING", "CANCELLED"),
    held: dispatched || delivered || deciding,
    tooLate: deciding && !dispatched,
    refused: deciding && dispatched && !o.review,
    checking: reached("RECONCILING") && !delivered && !deciding,
    release: deciding,
  };
}

/** The four steps of a held purchase, from the states reported so far. */
function flow(visible: OrderEvent[], o: Order, external: boolean): Row[] {
  const f = facts(visible, o);
  const brand = o.productName;
  const price = ckbText(ckb(o.assetAmount));
  const what = orderWhat(o);

  const pay: Status = f.paid ? "done" : f.reached("EXPIRED") ? "fail" : "doing";
  const hold: Status = f.held ? "done" : f.paid ? "doing" : "todo";
  const topup: Status = f.delivered ? "done" : f.release ? "fail" : f.held ? "doing" : "todo";
  const collect: Status = f.reached("SETTLED", "CANCELLED") ? "done" : f.delivered || f.release ? "doing" : "todo";

  return [
    { key: "pay", status: pay, icon: <Wallet size={18} aria-hidden />, title: `Pay ${price}`,
      sub: pay === "fail" ? "The invoice expired unpaid" : f.paid ? "Sent over Fiber" : "Waiting for the payment",
      word: { todo: "", doing: "Paying…", done: "Sent", fail: "Expired" }[pay] },
    { key: "hold", status: hold, icon: <LockSimple size={18} aria-hidden />, title: "Fiber holds it",
      sub: f.held ? `${price} locked, not yet Karto's` : `Until ${brand} confirms`,
      word: { todo: "", doing: "Locking…", done: "Held", fail: "" }[hold] },
    { key: "topup", status: topup, icon: topup === "fail" ? <XCircle size={18} aria-hidden /> : <DeviceMobile size={18} aria-hidden />, title: `${brand} delivers`,
      sub: f.checking ? "Processing. Asking again" : f.tooLate ? "Hold too close to expiry. Nothing sent" : f.deadline ? "Not confirmed in time" : what,
      word: { todo: "", doing: f.checking ? "Checking…" : "Sending…", done: "Delivered", fail: f.tooLate ? "Not sent" : f.deadline ? "Not confirmed" : "Failed" }[topup] },
    f.release
      ? { key: "collect", status: collect, icon: <ArrowUUpLeft size={18} aria-hidden />, title: "Fiber releases it",
          sub: external ? "Karto didn't collect it. Check your node" : `${price} back to you`,
          word: { todo: "", doing: "Releasing…", done: external ? "Not collected" : "Released", fail: "" }[collect] }
      : { key: "collect", status: collect, icon: <Storefront size={18} aria-hidden />, title: "Karto collects",
          sub: `Once ${brand} confirms`,
          word: { todo: "", doing: "Collecting…", done: "Collected", fail: "" }[collect] },
  ];
}

function headline(rows: Row[], f: ReturnType<typeof facts>, brand: string, external: boolean) {
  const [pay, hold, , collect] = rows as [Row, Row, Row, Row];
  if (pay.status === "fail") return "Expired. Nothing was charged.";
  if (collect.status === "done") {
    if (!f.release) return "Delivered";
    const after = external ? "Karto didn't collect it." : "Nothing was charged.";
    return f.deadline ? `${brand} didn't confirm in time. ${after}`
      : f.refused ? `${brand} couldn't deliver it. ${after}` : external ? "Cancelled. Karto didn't collect it." : "Released. Nothing was charged.";
  }
  if (f.checking) return `${brand} is processing it`;
  if (hold.status === "done") return `Held by Fiber while ${brand} delivers`;
  return "Paying";
}

/** Tokens and PINs are what the buyer came for, so they sit above the receipt rows, one tap to copy. */
function Codes({ tx }: { tx: Transaction | null }) {
  const codes = [...(tx?.token ? [{ label: "Token", value: tx.token }] : []), ...(tx?.pins ?? []).map((p, i, all) => ({ label: all.length > 1 ? `PIN ${i + 1}` : "PIN", value: p }))];
  if (!codes.length) return null;
  return (
    <div className="codes">
      {codes.map(c => {
        const clean = c.value.replace(/^\s*token\s*:\s*/i, "");
        return (
          <button key={c.label + clean} type="button" className="code" onClick={() => copy(clean, c.label)}>
            <span className="muted small">{c.label}</span>
            <span className="code-value mono">{/^\d{12,}$/.test(clean) ? clean.replace(/(\d{4})(?=\d)/g, "$1 ") : clean}</span>
            <Copy size={18} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

function heldFor(events: OrderEvent[]) {
  const from = events.find(e => /^Received/.test(e.message))?.at;
  const to = events.find(e => e.state === "SETTLED" || e.state === "CANCELLED")?.at;
  if (!from || !to) return null;
  const s = (to - from) / 1000;
  return s < 90 ? `${s.toFixed(1)} s` : `${Math.round(s / 60)} min`;
}

export function Station({ at, label, children }: { at: number; label: string; children?: React.ReactNode }) {
  return (
    <div className="station" style={{ left: `${at}%` }}>
      <span className="station-slot">{Children.toArray(children).length ? children : <span className="station-dot" />}</span>
      <span className="station-label">{label}</span>
    </div>
  );
}

/** A finished step, landed on its station: the row's icon flies here and stays, inverted. */
function Chip({ layoutId, row }: { layoutId: string; row: Row }) {
  return <motion.span layoutId={layoutId} layoutCrossfade={false} className="station-chip" data-status={row.status} style={{ borderRadius: 22 }} transition={FLIGHT}>{row.icon}</motion.span>;
}

/** A token that travels the lane on an arc, stretching as it moves and settling with a little overshoot. */
export function Token({ from, at, tone, children }: { from?: number; at: number; tone?: string; children: React.ReactNode }) {
  const [start] = useState(from ?? at); // the airtime leaves the carrier, it does not appear mid-lane
  const prev = useRef(start);
  const back = at < prev.current; // a refusal returning your money bounces more than going forward
  const reduce = useReducedMotion();
  const [scope, animate] = useAnimate<HTMLSpanElement>();
  useEffect(() => {
    if (at === prev.current) return;
    prev.current = at;
    if (!reduce) animate(".token", { y: [0, -14, 0], scaleX: [1, 1.14, 1], scaleY: [1, 0.9, 1] }, { duration: 0.55, ease: "easeInOut" });
  }, [at, animate, reduce]);
  // The outer span holds the lane position (declared, so a remount can't strand it); the inner one squashes and stretches.
  return (
    <motion.span ref={scope} className="token-pos" initial={{ left: `${start}%` }} animate={{ left: `${at}%` }}
      transition={reduce ? { duration: 0 } : back ? { type: "spring", stiffness: 240, damping: 13 } : { type: "spring", stiffness: 170, damping: 20 }}>
      <span className="token" data-tone={tone}>{children}</span>
    </motion.span>
  );
}
