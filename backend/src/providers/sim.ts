import type { DatabaseSync } from "node:sqlite";
import type { Product, Transaction } from "../../../shared/contract.ts";
import { RequestError } from "../orders/store.ts";
import { assetPrice, Rejected, type FulfillmentProvider } from "./provider.ts";

export function simProvider(db: DatabaseSync, units: number): FulfillmentProvider {
  // A durable provider queue, independent of the merchant's knowledge of the tx.
  // The scheduled result becomes visible even if the API is down at ready_at.
  db.exec(`CREATE TABLE IF NOT EXISTS sim_topups (
    id INTEGER PRIMARY KEY, identifier TEXT UNIQUE, outcome TEXT, ready_at INTEGER, status TEXT
  )`);
  function completeDue() {
    if (db.isOpen) db.prepare(`UPDATE sim_topups SET status=outcome
      WHERE ready_at<=? AND (status IS NULL OR status='PROCESSING')`).run(Date.now());
  }
  function read(identifier: string): Transaction | null {
    completeDue(); // catch up on jobs whose timers were lost on restart
    const row = db.prepare("SELECT * FROM sim_topups WHERE identifier=?").get(identifier);
    if (!row?.status) return null;
    return { transactionId: String(row.id), customIdentifier: identifier,
      status: row.status as Transaction["status"] };
  }
  return {
    async countries() {
      return [{ code: "NG", name: "Nigeria", prefix: "234", currency: "NGN" },
        { code: "KE", name: "Kenya", prefix: "254", currency: "KES" }];
    },
    async catalog({ country, category, productId }) {
      if (country !== "NG" && country !== "KE") throw new RequestError(400, "Unknown country");
      const categories = [{ id: "airtime", name: "Airtime" }, { id: "data", name: "Data" }];
      if (!category) return { categories, products: [] };
      if (!categories.some(c => c.id === category)) throw new RequestError(400, "Unknown category");
      const names = country === "NG" ? ["MTN Nigeria", "Airtel Nigeria"] : ["Safaricom Kenya"];
      const products = names.map(name => {
        const id = name.split(" ")[0]!.toLowerCase() + (category === "data" ? "-data" : "");
        return { id, serviceID: id, name };
      });
      if (!productId) return { categories, products };
      const summary = products.find(p => p.id === productId);
      if (!summary) throw new RequestError(400, "Unknown product");
      const product: Product = { ...summary, amountCurrency: "NGN", min: 50, max: 100000, fields: [],
        accountLabel: "Phone number", verify: false, variations: category === "airtime" ? [] :
          [350, 600, 1000, 2000].map((amount, i) => ({ amount, code: String(i + 1),
            name: ["500 MB", "1 GB", "2 GB", "5 GB"][i]!, assetAmount: assetPrice(amount, units) })) };
      return { categories, products, product };
    },
    async verify() { throw new RequestError(400, "This product does not support verification"); },
    async options() { throw new RequestError(400, "Unknown option"); },
    async submit(order, fault, startBefore) {
      if (Date.now() >= startBefore) throw new Rejected("Insufficient safe TLC time");
      const dropped = fault === "ambiguous_timeout";
      const outcome = fault === "provider_reject" ? "REFUNDED" : "SUCCESSFUL";
      const tx = db.prepare("INSERT INTO sim_topups(identifier,outcome,ready_at,status) VALUES (?,?,?,?)")
        .run(order.customIdentifier!, outcome, Date.now() + 250, dropped ? null : "PROCESSING");
      setTimeout(completeDue, 250).unref();
      if (dropped) throw Error("Simulated response drop");
      return { transactionId: String(tx.lastInsertRowid), customIdentifier: order.customIdentifier!, status: "PROCESSING" };
    },
    async status(tx) {
      const current = read(tx.customIdentifier);
      if (current?.transactionId !== tx.transactionId) throw Error("Unknown transaction");
      return current;
    },
    async findByIdentifier(identifier) { return read(identifier); },
  };
}
