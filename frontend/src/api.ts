import type {
  CatalogResponse, CountriesResponse, CreateOrderRequest, CreateOrderResponse, FaultMode, HealthResponse,
  OptionsResponse, Order, OrderDetail, OrderState, VerifyRequest, VerifyResponse, WalletResponse, Channel,
} from "../../shared/contract.ts";

export type * from "../../shared/contract.ts";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `Karto could not reach the server (${res.status}).`), { status: res.status });
  return body as T;
}

const query = (q: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

export const api = {
  health: () => call<HealthResponse>("/api/health"),
  countries: () => call<CountriesResponse>("/api/countries"),
  catalog: (country: string, category?: string, productId?: string) =>
    call<CatalogResponse>(`/api/catalog?${query({ country, category, productId })}`),
  options: (key: string, parent?: string) => call<OptionsResponse>(`/api/options?${query({ key, parent })}`),
  verify: (body: VerifyRequest) => call<VerifyResponse>("/api/verify", post(body)),
  wallet: () => call<WalletResponse>("/api/wallet"),
  // An order this server doesn't know (another database, a reset) is dropped from the saved list for good.
  order: (id: string) => call<OrderDetail>(`/api/orders/${id}`)
    .catch(e => { if (e.status === 404) mine.forget(id); throw e; }),
  create: (body: CreateOrderRequest) => call<CreateOrderResponse>("/api/orders", post(body)),
  payDemo: (id: string, faultMode: FaultMode) => call<OrderDetail>(`/api/orders/${id}/pay-demo`, post({ faultMode })),
  reconcile: (id: string) => call<OrderDetail>(`/api/orders/${id}/reconcile`, { method: "POST" }),
};

/** Orders this browser made. The shared order list holds other people's numbers, so history reads only these. */
const KEY = "karto.orders";
export const mine = {
  ids: (): string[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } },
  add(id: string) {
    localStorage.setItem(KEY, JSON.stringify([id, ...mine.ids().filter(x => x !== id)].slice(0, 30)));
    localStorage.setItem(WATCH, JSON.stringify([...mine.watching(), id]));
  },
  /** Paid orders whose ending has not been announced yet; survives a reload, so no heads-up is lost or repeated. */
  watching: (): string[] => { try { return JSON.parse(localStorage.getItem(WATCH) ?? "[]"); } catch { return []; } },
  unwatch(id: string) { localStorage.setItem(WATCH, JSON.stringify(mine.watching().filter(x => x !== id))); },
  forget(id: string) { localStorage.setItem(KEY, JSON.stringify(mine.ids().filter(x => x !== id))); mine.unwatch(id); },
};
const WATCH = "karto.watch";

export const ENDED: OrderState[] = ["SETTLED", "CANCELLED", "EXPIRED"];
export const isEnded = (o: Order) => ENDED.includes(o.state);

/** CKB has 8 decimals; a hex channel balance or a decimal base-unit string becomes whole CKB. */
export const ckb = (units: string | bigint) => Number(BigInt(units)) / 1e8;
export const held = (channels: Channel[] | undefined) => (channels ?? []).reduce((s, c) => s + ckb(c.offered_tlc_balance), 0);
export const spendable = (channels: Channel[] | undefined) => (channels ?? []).reduce((s, c) => s + ckb(c.local_balance), 0);
