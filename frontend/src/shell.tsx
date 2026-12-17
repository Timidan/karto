import { useEffect, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowClockwise, CaretDown, CaretLeft, Check, Copy, DeviceMobile, GraduationCap, House, Lightning,
  LockSimple, MagnifyingGlass, Receipt, ShieldCheck, SquaresFour, Television, Wallet, WifiHigh, type Icon,
} from "@phosphor-icons/react";
import type { Choice as Category, HealthResponse, Order } from "./api.ts";
import { held, spendable } from "./api.ts";
import { shortCategory } from "./format.ts";
import { buzz } from "./headsup.tsx";
import { OrderRow } from "./history.tsx";
import { Station, Token } from "./order.tsx";
import { Ckb, copy, DrawnCheck, Sheet, Swap } from "./ui.tsx";

export type Tab = "home" | "orders" | "wallet";
const TABS: [Tab, string, Icon][] = [["home", "Home", House], ["orders", "Orders", Receipt], ["wallet", "Wallet", Wallet]];

/** Phone only: Nest's grey track, the lighter block slides under the open tab. Desktop gets the same links in the header. */
export function TabBar({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <nav className="tabbar" aria-label="Sections">
      <div className="tabbar-track" style={{ "--t": TABS.findIndex(t => t[0] === tab) } as React.CSSProperties}>
        {TABS.map(([key, label, Glyph]) => (
          <button key={key} type="button" aria-current={key === tab ? "page" : undefined} onClick={() => { buzz(8); onTab(key); }}>
            <Glyph size={24} weight={key === tab ? "fill" : "regular"} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

export function HeaderLinks({ tab, onTab }: { tab: Tab | null; onTab: (t: Tab) => void }) {
  return (
    <nav className="top-links" aria-label="Sections">
      {TABS.slice(1).map(([key, label, Glyph]) => (
        <button key={key} type="button" className="icon-btn" aria-label={label} aria-current={key === tab ? "page" : undefined} onClick={() => onTab(key)}>
          <Glyph size={22} weight={key === tab ? "fill" : "regular"} aria-hidden />
        </button>
      ))}
    </nav>
  );
}

/** Pushed pages: back arrow, optional title. */
export function AppBar({ title, onBack }: { title?: string; onBack: () => void }) {
  return (
    <header className="appbar">
      <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}><CaretLeft size={24} aria-hidden /></button>
      {title && <h1 className="appbar-title">{title}</h1>}
    </header>
  );
}

// Matched on id and name together: Ghana's categories are ids "1" and "4", named "Mobile Top Up" and "Mobile Data".
const ICONS: [RegExp, Icon][] = [
  [/airtime|top ?up/i, DeviceMobile], [/data/i, WifiHigh], [/\btv\b|tv-/i, Television], [/electric/i, Lightning],
  [/educat/i, GraduationCap], [/insur/i, ShieldCheck],
];
export const categoryIcon = (c: Category) => ICONS.find(([r]) => r.test(`${c.id} ${c.name}`))?.[1] ?? SquaresFour;

// Karto's promise, replayed on a loop: Fiber holds the payment, the carrier answers, then Karto collects
// or the hold goes back. Every other run is a refusal, because that is the case Karto exists for.
const RUNS = [
  [{ at: 0, say: "You pay 0.01 CKB" }, { at: 50, say: "Fiber holds it" }, { at: 50, say: "MTN delivers ₦500", tone: "ok" }, { at: 100, say: "Karto collects", tone: "ok" }],
  [{ at: 0, say: "You pay 0.01 CKB" }, { at: 50, say: "Fiber holds it" }, { at: 50, say: "MTN refuses", tone: "fail" }, { at: 0, say: "The hold comes back to you", tone: "fail" }],
];
function HoldReplay() {
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 1500); return () => clearInterval(t); }, []);
  const run = Math.floor(tick / 4);
  const beat = RUNS[run % 2]![tick % 4]!;
  return (
    <div className="replay" aria-live="off">
      <p className="replay-say"><Swap k={`${run}-${tick % 4}`}>{beat.say}</Swap></p>
      <div className="lane" aria-hidden>
        <Station at={0} label="You" />
        <Station at={50} label="Fiber" />
        <Station at={100} label="Karto">{beat.tone === "ok" && beat.at === 100 && <DrawnCheck size={20} />}</Station>
        <Token key={run} from={0} at={beat.at} tone={beat.tone === "fail" ? "fail" : beat.at === 50 ? "held" : undefined}>
          {beat.at === 50 && beat.tone !== "fail" && <LockSimple size={12} weight="bold" aria-hidden />}0.01 CKB
        </Token>
      </div>
      <p className="replay-note">Testnet. No real money, airtime or bills.</p>
    </div>
  );
}

export function Home({ categories, heldNow, recent, onCategory, onOpen, onAgain }: {
  categories: Category[] | null; heldNow: Order[]; recent: Order[] | null;
  onCategory: (id: string) => void; onOpen: (id: string) => void; onAgain: (o: Order) => void;
}) {
  return (
    <div className="home">
      <HoldReplay />

      {heldNow.length > 0 && (
        <section className="pinned" aria-label="Held now">
          {heldNow.map(o => <OrderRow key={o.id} order={o} onOpen={onOpen} />)}
        </section>
      )}

      <section aria-label="Pay for">
        <h1 className="sr-only">Pay for airtime, data and bills</h1>
        <div className="services">
          {(categories ? [...categories].sort((x, y) => +(categoryIcon(x) === SquaresFour) - +(categoryIcon(y) === SquaresFour)) : Array.from({ length: 4 }, () => null)).map((c, i) => {
            if (!c) return <span key={i} className="skeleton service-skel" />;
            const Glyph = categoryIcon(c);
            return (
              <motion.button key={c.id} type="button" className="service" whileTap={{ scale: 0.94 }} onClick={() => { buzz(8); onCategory(c.id); }}>
                <Glyph size={30} aria-hidden />
                <span>{shortCategory(c)}</span>
              </motion.button>
            );
          })}
        </div>
      </section>

      {!!recent?.length && (
        <section className="group" aria-label="Recent">
          <h2 className="group-title">Recent</h2>
          <ul className="tx-list">
            {recent.map(o => (
              <li key={o.id} className="tx-again">
                <OrderRow order={o} onOpen={onOpen} />
                <button type="button" className="icon-btn" aria-label={`Send again: ${o.productName} to ${o.billersCode}`} onClick={() => { buzz(8); onAgain(o); }}>
                  <ArrowClockwise size={20} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function WalletPage({ health }: { health: HealthResponse | null }) {
  if (!health) return <span className="skeleton" style={{ width: "100%", height: 160 }} />;
  const sim = health.fiberMode === "fiber_sim";
  const merchant = health.nodes.merchant;
  return (
    <div className="page">
      <h1 className="page-title">Wallet</h1>
      <div className="balance still">
        <span className="balance-label">Test wallet</span>
        <span className="balance-figure"><Ckb value={spendable(health.channels.payer)} /></span>
        <span className="balance-note">{sim ? "Simulated Fiber" : "Fiber testnet"}. Karto's CKB, on its own node, pays your test orders.</span>
      </div>
      <dl className="rows">
        <dt>Held now</dt><dd><Ckb value={held(health.channels.payer)} /></dd>
        <dt>Shop node</dt><dd><Ckb value={spendable(health.channels.merchant)} /></dd>
        <dt>Fiber node</dt><dd>fnn {merchant.version}</dd>
      </dl>
      <section className="group">
        <h2 className="group-title">Your own Fiber node</h2>
        {sim ? <p className="muted small">This server simulates Fiber, so only the test wallet can pay.</p> : (
          <>
            <p className="small">Pay from a testnet node with a channel to Bracer, a public router. Karto's shop node has one.</p>
            <button type="button" className="code" onClick={() => copy(merchant.pubkey, "Shop node key")}>
              <span className="muted small">Shop node key</span>
              <span className="mono small" style={{ overflowWrap: "anywhere" }}>{merchant.pubkey}</span>
              <Copy size={18} aria-hidden />
            </button>
          </>
        )}
      </section>
    </div>
  );
}

export type Option = { value: string; label: string; sub?: string; mark?: React.ReactNode };

/** Long lists open in a sheet with search instead of the phone's dropdown wheel. */
export function Picker({ label, value, options, onChange, placeholder = "Choose", disabled }: {
  label: string; value: string; options: Option[]; onChange: (v: string) => void; placeholder?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find(o => o.value === value);
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <button type="button" className="picker" disabled={disabled} aria-label={`${label}: ${current?.label ?? placeholder}`}
        onClick={() => { buzz(8); setOpen(true); }}>
        {current?.mark}
        <span className="picker-text">
          <span className={current ? undefined : "muted"}>{current?.label ?? placeholder}</span>
          {current?.sub && <span className="muted small">{current.sub}</span>}
        </span>
        <CaretDown size={16} aria-hidden />
      </button>
      <PickSheet open={open} onOpenChange={setOpen} label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

export function PickSheet({ open, onOpenChange, label, value, options, onChange }: {
  open: boolean; onOpenChange: (o: boolean) => void; label: string; value: string; options: Option[]; onChange: (v: string) => void;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter(o => `${o.label} ${o.sub ?? ""}`.toLowerCase().includes(needle)) : options;
  return (
    <Sheet open={open} onOpenChange={o => { if (!o) setQ(""); onOpenChange(o); }} title={label}>
      {options.length > 12 && (
        <label className="search">
          <MagnifyingGlass size={18} aria-hidden />
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={`Search ${options.length}`} aria-label={`Search ${label.toLowerCase()}`} />
        </label>
      )}
      <ul className="pick-list" role="listbox" aria-label={label}>
        {shown.map(o => (
          <li key={o.value}>
            <button type="button" role="option" aria-selected={o.value === value} className="pick"
              onClick={() => { buzz(8); onChange(o.value); setQ(""); onOpenChange(false); }}>
              {o.mark}
              <span className="picker-text"><span>{o.label}</span>{o.sub && <span className="muted small">{o.sub}</span>}</span>
              {o.value === value && <Check size={18} aria-hidden />}
            </button>
          </li>
        ))}
        {!shown.length && <li className="muted small">Nothing matches “{q}”.</li>}
      </ul>
    </Sheet>
  );
}

/** Regional-indicator flag from a two-letter code; phones draw it, the select still names the country. */
export const flag = (code: string) => code.length === 2 ? String.fromCodePoint(...[...code.toUpperCase()].map(ch => 0x1f1a5 + ch.charCodeAt(0))) : "";
