import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FaultMode, Hex, Order, OrderDetail, OrderState } from "../../../shared/contract.ts";
import type { Config } from "../config.ts";

export class RequestError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface Snapshot extends Omit<OrderDetail, "proof" | "check"> {
  fault: FaultMode;
  hosted: boolean;
  inboundChannelId?: Hex; // The committed final hop disappears from pending_tlcs after removal.
  payAnswered?: boolean;
  settleAccepted?: boolean;
  version: number;
}

export function openStore(config: Config) {
  const { dbPath, live, router, currency, script, vtpass } = config;
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, preimage TEXT NOT NULL, snapshot TEXT NOT NULL,
      state TEXT GENERATED ALWAYS AS (json_extract(snapshot,'$.order.state')),
      version INTEGER GENERATED ALWAYS AS (json_extract(snapshot,'$.version'))
    );
    CREATE TABLE IF NOT EXISTS environment (id INTEGER PRIMARY KEY, profile TEXT NOT NULL)`);
  // A simulated carrier result must never settle a hold created in a different mode.
  const profile = JSON.stringify({ live, router, currency, script, sandbox: vtpass ? "vtpass_sandbox" : false });
  db.prepare("INSERT OR IGNORE INTO environment VALUES (1,?)").run(profile);
  if (db.prepare("SELECT profile FROM environment").get()?.profile !== profile) {
    db.close();
    throw Error("Karto modes or asset changed. Use a separate DB_PATH for each configuration.");
  }
  return {
    db,
    insert(order: Order, preimage: Hex): Snapshot {
      const snap: Snapshot = { order, transaction: null, fault: "none", hosted: false, version: 0,
        events: [{ at: order.createdAt, state: order.state, message: "Hold secret persisted" }] };
      db.prepare("INSERT INTO orders(id,preimage,snapshot) VALUES (?,?,?)")
        .run(order.id, preimage, JSON.stringify(snap));
      return snap;
    },
    read(id: string): Snapshot {
      const row = db.prepare("SELECT snapshot FROM orders WHERE id=?").get(id);
      if (!row) throw new RequestError(404, "Unknown order");
      return JSON.parse(String(row.snapshot));
    },
    preimage(id: string): Hex {
      return db.prepare("SELECT preimage FROM orders WHERE id=?").get(id)!.preimage as Hex;
    },
    // One compare-and-swap persists the decision, provider evidence and event.
    // Only the writer that wins this update can issue its corresponding side effect.
    save(snap: Snapshot, state: OrderState, message?: string) {
      const version = snap.version++;
      snap.order.state = state;
      if (message) snap.events.push({ at: Date.now(), state, message });
      const saved = db.prepare("UPDATE orders SET snapshot=? WHERE id=? AND version=?")
        .run(JSON.stringify(snap), snap.order.id, version);
      if (!saved.changes) throw new RequestError(409, "Order advanced concurrently");
    },
    active(): string[] {
      return db.prepare("SELECT id FROM orders WHERE state NOT IN ('SETTLED','CANCELLED','EXPIRED')")
        .all().map(row => String(row.id));
    },
  };
}
export type Store = ReturnType<typeof openStore>;
