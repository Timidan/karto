// Shared parts: Base UI drawer for sheets, NumberFlow for figures, Motion for the moves, Phosphor icons.
import { useId, useState } from "react";
import { Drawer } from "@base-ui/react/drawer";
import NumberFlow from "@number-flow/react";
import { AnimatePresence, motion } from "motion/react";
import { Copy, Warning, X } from "@phosphor-icons/react";
import { buzz, headsUp } from "./headsup.tsx";
import { ckbFormat } from "./format.ts";

export const SNAP = { type: "spring", stiffness: 520, damping: 38 } as const;

export async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    headsUp({ tone: "info", icon: <Copy size={18} aria-hidden />, title: `${what} copied` });
  } catch {
    headsUp({ tone: "fail", icon: <Warning size={18} aria-hidden />, title: `Unable to copy the ${what.toLowerCase()}`, detail: "Select it and copy it by hand." });
  }
}

/** A CKB figure that rolls to its new value; NumberFlow stays still under reduced motion. */
export function Ckb({ value }: { value: number }) {
  return <span className="fig"><NumberFlow value={value} locales="en-US" format={ckbFormat(value)} /> CKB</span>;
}

/** Swaps text in place: the old value lifts out as the new one rises in. */
export function Swap({ k, children, className }: { k: string; children: React.ReactNode; className?: string }) {
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span key={k} className={className ?? "swap"} initial={{ y: 14, opacity: 0, filter: "blur(4px)" }}
        animate={{ y: 0, opacity: 1, filter: "blur(0px)" }} exit={{ y: -14, opacity: 0, filter: "blur(4px)" }} transition={SNAP}>
        {children}
      </motion.span>
    </AnimatePresence>
  );
}

/** A check that draws itself: the disc lands with a small overshoot, then the stroke runs. */
export function DrawnCheck({ size = 18, still = false }: { size?: number; still?: boolean }) {
  return (
    <motion.svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="drawn-check"
      initial={still ? false : { scale: 0.5 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 600, damping: 15 }}>
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <motion.path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="var(--check-ink)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
        initial={still ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.3, ease: "easeOut", delay: 0.1 }} />
    </motion.svg>
  );
}

export function Sheet({ open, onOpenChange, title, children }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Backdrop className="backdrop" />
        <Drawer.Viewport className="sheet-viewport">
          <Drawer.Popup className="sheet">
            <div className="sheet-handle" aria-hidden />
            <div className="sheet-head">
              <Drawer.Title className="t-title">{title}</Drawer.Title>
              <Drawer.Close className="icon-btn" aria-label="Close"><X size={18} aria-hidden /></Drawer.Close>
            </div>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** A selector: one grey track, the chosen block slides to the option you tap. Never styled like a button. */
export function Track<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: React.ReactNode }[]; onChange: (v: T) => void; label: string;
}) {
  const id = useId();
  return (
    <div className="track" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => { buzz(8); onChange(o.value); }}>
          {o.value === value && <motion.span layoutId={id} layoutDependency={value} className="track-thumb" transition={SNAP} />}
          <span className="track-label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

const BRAND: Record<string, { bg: string; fg: string; text: string }> = {
  mtn: { bg: "#ffcb05", fg: "#000", text: "MTN" },
  airtel: { bg: "#e40000", fg: "#fff", text: "airtel" },
  glo: { bg: "#50b848", fg: "#fff", text: "glo" },
  "9mobile": { bg: "#006e3a", fg: "#fff", text: "9m" },
  safaricom: { bg: "#3cb043", fg: "#fff", text: "S" },
  dstv: { bg: "#0079c2", fg: "#fff", text: "DStv" },
  gotv: { bg: "#61b33a", fg: "#fff", text: "GOtv" },
  startimes: { bg: "#f39200", fg: "#fff", text: "Star" },
  showmax: { bg: "#e50064", fg: "#fff", text: "S" },
};

/** The provider's own logo when the catalogue has one, else its colours on a small mark. */
export function ProductMark({ brand, name, image, size = 32 }: { brand: string; name: string; image?: string; size?: number }) {
  // VTpass's logo URLs sometimes 404; the colour mark stands in.
  const [broken, setBroken] = useState(false);
  if (image && !broken) return <img className="netmark" src={image} alt="" width={size} height={size} onError={() => setBroken(true)} />;
  const initials = name.split(/\s+/).filter(w => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map(w => w[0]!.toUpperCase()).join("");
  const b = BRAND[brand] ?? { bg: "#333", fg: "#f2f2f2", text: initials || "?" };
  return (
    <span className="netmark" aria-hidden style={{ background: b.bg, color: b.fg, width: size, height: size, fontSize: size * (b.text.length > 4 ? 0.22 : 0.3) }}>
      {b.text}
    </span>
  );
}

// Sunbird: the bird that brings the top-up. Drawn wordmark, so the header never waits on a font.
export function Logo({ height = 28 }: { height?: number }) {
  return (
    <svg height={height} viewBox="0 0 336 96" fill="currentColor" aria-hidden="true">
      <g transform="translate(48 48) scale(.96) translate(-48 -48)">
        <path d="M5 8C35 8 54 23 54 49C27 49 10 33 5 8Z"/>
        <path fillRule="evenodd" d="M1 85Q20 69 23 49C32 56 43 59 52 57Q62 55 62 41C62 24 79 21 86 34L96 40L86 44C80 70 52 87 1 85ZM79 38.5A4.5 4.5 0 1 0 70 38.5A4.5 4.5 0 1 0 79 38.5Z"/>
      </g>
      <g transform="translate(120 0)">
        <path d="M0 19H13.7V44.9L36.2 19H52.3L30.4 43L53 77H36.6L21.4 52.8L13.7 61.2V77H0Z"/>
        <path fillRule="evenodd" d="M50.5 55.1C50.5 41.3 58.6 31.9 70.1 31.9C76.2 31.9 80.8 34.7 83.2 38.9V33H96V77H83.2V71.3C80.5 75.6 76 78.1 69.9 78.1C58.3 78.1 50.5 68.7 50.5 55.1ZM63.7 55C63.7 62.6 67.6 67.2 73.6 67.2S83.6 62.6 83.6 55S79.6 42.8 73.6 42.8S63.7 47.4 63.7 55Z"/>
        <path d="M103.4 33H116.2V41.9C118.5 35.5 122.9 32 129.5 32H131.8V45H127.6C120.6 45 116.5 49 116.5 56.6V77H103.4Z"/>
        <path d="M142.2 43H135V33H142.2V22.9L155.2 19V33H165.6V43H155.2V61.3C155.2 65.5 157.4 67.2 161.2 67.2C162.8 67.2 164.2 66.9 165.8 66.4V76.5C163.1 77.5 160.2 78 156.8 78C147.4 78 142.2 73.2 142.2 63.7Z"/>
        <path fillRule="evenodd" d="M168.4 55C168.4 41.3 177.8 31.9 191.7 31.9S215 41.3 215 55S205.6 78.1 191.7 78.1S168.4 68.7 168.4 55ZM181.7 55C181.7 63 185.7 67.5 191.7 67.5S201.7 63 201.7 55S197.7 42.5 191.7 42.5S181.7 47 181.7 55Z"/>
      </g>
    </svg>
  );
}
