// Heads-ups: one message at a time drops from the top as a pill, opens to say what happened, then
// tucks back up. Swipe it up to dismiss; tap it to open what it is about.
import { useEffect, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";

export type Tone = "done" | "fail" | "info";
type HeadsUp = { id: number; tone: Tone; icon: React.ReactNode; title: string; detail?: string; onOpen?: () => void };

let current: HeadsUp | null = null;
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach(f => f());
const dismiss = (id: number) => { if (current?.id === id) { current = null; emit(); } };

/** Android Chrome only; elsewhere this does nothing. */
export const buzz = (pattern: number | number[]) => { navigator.vibrate?.(pattern); };

export function headsUp(h: Omit<HeadsUp, "id">) {
  current = { ...h, id: ++seq };
  emit();
  buzz(h.tone === "fail" ? [30, 60, 30] : h.tone === "done" ? [12, 50, 12] : 10);
}

const MORPH = { type: "spring", stiffness: 420, damping: 32 } as const;

export function HeadsUpHost() {
  const h = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => current);
  const [open, setOpen] = useState(false);

  // The pill lands first and opens a beat later, so the eye finds it before it reads it.
  useEffect(() => {
    if (!h) return;
    setOpen(false);
    const t = [setTimeout(() => setOpen(true), 220), setTimeout(() => setOpen(false), 4600), setTimeout(() => dismiss(h.id), 5000)];
    return () => t.forEach(clearTimeout);
  }, [h]);

  return (
    <div className="headsup-host" aria-live="polite">
      <AnimatePresence>
        {h && (
          <motion.div
            key={h.id}
            layout
            className={`headsup tone-${h.tone}`}
            data-open={open}
            style={{ borderRadius: 28 }}
            initial={{ y: -80, scaleX: 0.7, scaleY: 0.85 }}
            animate={{ y: 0, scaleX: 1, scaleY: 1 }}
            exit={{ y: -90, scaleX: 0.8, opacity: 0, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }}
            transition={MORPH}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.7, bottom: 0.08 }}
            onDragEnd={(_, i) => { if (i.offset.y < -24 || i.velocity.y < -300) dismiss(h.id); }}
            onTap={() => { h.onOpen?.(); dismiss(h.id); }}
            role={h.onOpen ? "button" : "status"}
            tabIndex={h.onOpen ? 0 : undefined}
            onKeyDown={e => { if (h.onOpen && (e.key === "Enter" || e.key === " ")) { h.onOpen(); dismiss(h.id); } }}
          >
            <motion.span layout="position" transition={MORPH} className="headsup-icon">{h.icon}</motion.span>
            {/* The words fade out before the pill closes, so it never shrinks around blank space. */}
            <AnimatePresence initial={false}>
              {open && (
                <motion.span
                  className="headsup-text"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0, transition: { delay: 0.08, duration: 0.2 } }}
                  exit={{ opacity: 0, transition: { duration: 0.12 } }}
                >
                  <span className="headsup-title">{h.title}</span>
                  {h.detail && <span className="headsup-detail">{h.detail}</span>}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
