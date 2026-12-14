import type { Asset, FiberInvoice, Hex } from "../../shared/contract.ts";

export interface Script { code_hash: Hex; hash_type: string; args: Hex }
export function config(env: NodeJS.ProcessEnv = process.env) {
  function integer(key: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER) {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw Error(`Invalid ${key}`);
    return value;
  }
  const mode = env.FIBER_MODE ?? "sim";
  if (mode !== "live" && mode !== "sim") throw Error("Invalid FIBER_MODE");
  const port = integer("PORT", 3100, 1024, 65535);
  const currency = env.FIBER_CURRENCY ?? "Fibt";
  if (currency !== "Fibt" && currency !== "Fibb" && currency !== "Fibd") throw Error("Invalid FIBER_CURRENCY");
  const script: Script | undefined = env.UDT_TYPE_SCRIPT ? JSON.parse(env.UDT_TYPE_SCRIPT) : undefined;
  if (script !== undefined && (!script || !/^0x[\da-f]{64}$/i.test(script.code_hash)
    || !/^0x([\da-f]{2})*$/i.test(script.args) || !["type", "data", "data1", "data2"].includes(script.hash_type))) {
    throw Error("Invalid UDT_TYPE_SCRIPT");
  }
  const asset: Asset = script ? "cWBTC" : "CKB";
  const { VTPASS_API_KEY: apiKey, VTPASS_SECRET_KEY: secretKey, VTPASS_PUBLIC_KEY: publicKey } = env;
  const vtpass = apiKey && secretKey && publicKey
    ? { apiKey, secretKey, publicKey, email: env.VTPASS_EMAIL || "sandbox@example.com" } : null;
  if (!vtpass && (apiKey || secretKey || publicKey)) throw Error("Incomplete VTpass sandbox credentials");
  return {
    port,
    dbPath: env.DB_PATH || (vtpass ? `data/vtpass-${mode}.sqlite` : mode === "live" ? "data/live.sqlite" : "data/karto.sqlite"),
    live: mode === "live", router: env.FIBER_ROUTER === "true",
    currency: currency as FiberInvoice["invoice"]["currency"], script, asset, vtpass,
    pendingMs: integer("PROVIDER_PENDING_MS", 120_000),
    quoteUnits: integer("DEMO_QUOTE_UNITS", script ? 100 : 100_000_000),
    demoMaxCkb: integer("DEMO_MAX_CKB", 20, 0),
    demoDailyCkb: integer("DEMO_DAILY_CKB", 200, 0),
    expiry: integer("INVOICE_EXPIRY_SECONDS", 300, 1, 86_400),
    finalDelta: integer("FINAL_EXPIRY_DELTA_MS", 14_400_000, 9_600_000, 14 * 86_400_000),
    margin: integer("SAFE_FULFILLMENT_MARGIN_MS", 1_800_000),
    interval: integer("RECONCILE_INTERVAL_MS", 2000, 1, 2_147_483_647),
  };
}
export type Config = ReturnType<typeof config>;
