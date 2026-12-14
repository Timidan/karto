import { useEffect, useState } from "react";
import { motion } from "motion/react";
import type { Order } from "./api.ts";
import { api, ckb, isEnded, mine } from "./api.ts";
import { brandOf, ckbText, orderWhat, prettyAccount } from "./format.ts";
import { ProductMark } from "./ui.tsx";

const WORD: Record<string, string> = {
  SETTLED: "Delivered", CANCELLED: "Released", EXPIRED: "Expired", RECONCILING: "Checking", OPEN: "Not paid",
};
const word = (o: Order) => WORD[o.state] ?? "Held";

/** Orders this browser made, newest first; anything still held sits on top. */
export function useMyOrders(refresh: unknown) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all(mine.ids().map(id => api.order(id).then(d => d.order).catch(() => null)))
      .then(list => live && setOrders(list.filter((o): o is Order => !!o)));
    return () => { live = false; };
  }, [refresh]);
  return orders;
}

export const isHeld = (o: Order) => !isEnded(o) && o.state !== "OPEN";

export function OrdersPage({ onOpen }: { onOpen: (id: string) => void }) {
  const orders = useMyOrders(null);
  const heldOnes = orders?.filter(isHeld) ?? [];
  const rest = orders?.filter(o => !isHeld(o)) ?? [];
  return (
    <div className="page">
      <h1 className="page-title">Orders</h1>
      {orders === null && <span className="skeleton" style={{ width: "100%", height: 120 }} />}
      {orders?.length === 0 && <p className="muted">Your payments from this browser show here.</p>}
      {heldOnes.length > 0 && <Group title="Held" orders={heldOnes} onOpen={onOpen} />}
      {rest.length > 0 && <Group title={heldOnes.length ? "Earlier" : undefined} orders={rest} onOpen={onOpen} />}
    </div>
  );
}

function Group({ title, orders, onOpen }: { title?: string; orders: Order[]; onOpen: (id: string) => void }) {
  return (
    <section className="group">
      {title && <h2 className="group-title">{title}</h2>}
      <ul className="tx-list">
        {orders.map((o, i) => (
          <motion.li key={o.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 32, delay: Math.min(i, 8) * 0.035 }}>
            <OrderRow order={o} onOpen={onOpen} />
          </motion.li>
        ))}
      </ul>
    </section>
  );
}

export function OrderRow({ order: o, onOpen }: { order: Order; onOpen: (id: string) => void }) {
  return (
    <button className="tx" onClick={() => onOpen(o.id)}>
      <ProductMark brand={brandOf(o.serviceID, o.productName)} name={o.productName} size={32} />
      <span className="tx-main">
        <span>{orderWhat(o)} · {o.productName}</span>
        <span className="muted">{prettyAccount(o.billersCode)}</span>
      </span>
      <span className="tx-side">
        <span className="fig">{ckbText(ckb(o.assetAmount))}</span>
        <span className={`tx-state state-${word(o).toLowerCase().replace(" ", "-")}`}>{word(o)}</span>
      </span>
    </button>
  );
}
