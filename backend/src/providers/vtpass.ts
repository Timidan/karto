import type { Order, Transaction } from "../../../shared/contract.ts";
import type { Config } from "../config.ts";
import { RequestError } from "../orders/store.ts";
import { Rejected, type FulfillmentProvider } from "./provider.ts";
import { accountError, catalogApi, object, textValue, type Row } from "./vtpass-catalog.ts";

const sandbox = "https://sandbox.vtpass.com/api/";
const uncharged = new Set(["010", "011", "012", "013", "017", "018", "027", "028", "085", "087", "091"]);

export function paymentResult(id: string, response: unknown, operation: "pay" | "requery"): Transaction {
  const body = object(response);
  const tx = object(object(body.content).transactions);
  const code = typeof body.code === "string" && /^\d{3}$/.test(body.code) ? body.code : undefined;
  const result: Transaction = { customIdentifier: id, transactionId: String(tx.transactionId ?? id),
    status: "PROCESSING", code };
  const returnedId = body.requestId ?? body.request_id;
  if ((returnedId != null && returnedId !== id) || (code === "000" && returnedId !== id)) {
    return { customIdentifier: id, transactionId: id, status: "PROCESSING" };
  }
  if (operation === "pay" && code && uncharged.has(code)) {
    throw new Rejected(`VTpass ${code} · rejected before processing`);
  }
  if (code === "016" || code === "040") result.status = "REFUNDED";
  if (code === "000" && tx.status === "delivered") {
    result.status = "SUCCESSFUL";
    const extras = object(tx.extras);
    const cards = body.cards ?? body.tokens ?? body.pins ?? extras.cards ?? extras.pins;
    const pins: string[] = [], serials: string[] = [];
    if (Array.isArray(cards)) {
      for (const item of cards) {
        const card = object(item);
        const pin = textValue(card.Pin, card.pin, card.PIN, item);
        if (!pin) continue;
        pins.push(pin);
        serials.push(textValue(card.Serial, card.serialNumber) ?? "");
      }
    }
    const receipt = textValue(body.purchased_code, extras.purchased_code);
    const pin = textValue(body.Pin, body.pin, extras.pin, receipt?.match(/\bpin\s*:\s*([^,\s]+)/i)?.[1]);
    if (!pins.length && pin) pins.push(pin.replace(/^pin\s*:\s*/i, ""));
    if (pins.length) result.pins = pins;
    if (serials.some(Boolean)) result.serials = serials;
    const certificate = textValue(body.certUrl);
    if (certificate?.startsWith("https://")) result.certificateUrl = certificate;
    const token = textValue(body.token, extras.token, extras.Token, tx.token, pins.length || certificate ? undefined : receipt);
    if (token) result.token = token.replace(/^token\s*:\s*/i, "");
    result.units = textValue(body.units, extras.units, extras.Units, tx.units);
  }
  return result;
}

export function vtpass(keys: NonNullable<Config["vtpass"]>, units: number): FulfillmentProvider {
  async function request(path: string, body?: Row, deadline?: number) {
    const timeout = Math.min(20_000, deadline === undefined ? Infinity : deadline - Date.now());
    if (timeout <= 0) throw Error("Provider deadline elapsed");
    const response = await fetch(sandbox + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(timeout),
      headers: { "api-key": keys.apiKey, "Accept": "application/json",
        ...(body ? { "secret-key": keys.secretKey, "Content-Type": "application/json" } : { "public-key": keys.publicKey }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (path.startsWith("merchant-verify") && [400, 422].includes(response.status)) {
      throw accountError(object(await response.json()));
    }
    if (!response.ok) throw Error(`VTpass HTTP ${response.status}`);
    return object(await response.json());
  }

  // Cache discovery only. Never cache customer verification, payments or requery.
  const cache = new Map<string, { until: number; data: Promise<Row> }>();
  function get(path: string, params: Record<string, string> = {}) {
    const url = path + (Object.keys(params).length ? "?" + new URLSearchParams(params) : "");
    const entry = cache.get(url);
    if (entry && entry.until > Date.now()) return entry.data;
    const data = request(url).then(response => {
      if (!response.content) throw new RequestError(502, "VTpass catalogue unavailable");
      return response;
    }).catch(error => { cache.delete(url); throw error; });
    cache.set(url, { data, until: Date.now() + 3_600_000 });
    return data;
  }

  async function transact(path: "pay" | "requery", id: string, data: Row, deadline?: number) {
    // An unreadable response or a timeout says nothing about whether VTpass charged us.
    const response = await request(path, { ...data, request_id: id }, deadline).catch(() => null);
    return paymentResult(id, response, path);
  }
  async function requery(id: string, deadline?: number) {
    const tx = await transact("requery", id, {}, deadline);
    // 015 alone means the supplied request ID was never used.
    return tx.code === "015" ? "NOT_FOUND" as const : tx;
  }
  return {
    ...catalogApi(get, request, units),
    async submit(order: Order, _fault, deadline) {
      const { serviceID, phone, billersCode, variationCode, country, productId, category, extras } = order;
      const airtime = country === "NG" && category === "airtime";
      return transact("pay", order.customIdentifier!, {
        ...extras, accountId: undefined, serviceID, billersCode: extras?.accountId ?? billersCode,
        phone: airtime ? billersCode : phone, quantity: extras?.quantity ? Number(extras.quantity) : undefined,
        amount: order.inputAmount, variation_code: extras?.type ?? variationCode,
        ...(serviceID === "ui-insure" && { Plate_Number: billersCode, email: keys.email }),
        ...(serviceID === "smsclone" && { email: keys.email }),
        ...(country !== "NG" && { country_code: country, operator_id: productId,
          product_type_id: category, email: keys.email }),
      }, deadline);
    },
    status: (tx, deadline) => requery(tx.customIdentifier, deadline),
    findByIdentifier: requery,
  };
}
