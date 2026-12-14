import type {
  CatalogQuery, CatalogResponse, Choice, CountryInfo, CreateOrderRequest, FaultMode, OptionsQuery, Order,
  Product, Transaction, VerifyRequest, VerifyResponse,
} from "../../../shared/contract.ts";
import { RequestError } from "../orders/store.ts";

type LookupResult = Transaction | "NOT_FOUND" | null;

export interface FulfillmentProvider {
  countries(): Promise<CountryInfo[]>;
  catalog(query: CatalogQuery): Promise<Pick<CatalogResponse, "categories" | "products" | "product">>;
  options(query: OptionsQuery): Promise<Choice[]>;
  verify(product: Product, input: VerifyRequest): Promise<VerifyResponse>;
  submit(order: Order, fault: FaultMode, deadline: number): Promise<Transaction>;
  status(tx: Transaction, deadline?: number): Promise<LookupResult>;
  findByIdentifier(identifier: string, deadline?: number): Promise<LookupResult>;
}

export class Rejected extends Error {}

export function checkQuery(q: CatalogQuery & Partial<VerifyRequest>, purchase = false) {
  if (typeof q?.country !== "string" || !/^[A-Z]{2}$/.test(q.country) ||
      [q.category, q.productId].some(v => v !== undefined && (typeof v !== "string" || !v || v.length > 128)) ||
      (q.productId && !q.category) || (purchase && (!q.category || !q.productId))) {
    throw new RequestError(400, "Select a country, category and product");
  }
  if (!purchase) return;
  const { billersCode, variationCode, extras } = q;
  if (typeof billersCode !== "string" || !billersCode.trim() || billersCode.length > 128) {
    throw new RequestError(400, "Enter a valid account");
  }
  if ((variationCode !== undefined && (typeof variationCode !== "string" || variationCode.length > 128)) ||
      (extras !== undefined && (!extras || typeof extras !== "object" || Array.isArray(extras) ||
        Object.values(extras).some(value => typeof value !== "string" || value.length > 128)))) {
    throw new RequestError(400, "Check the plan and account details");
  }
}

export const NAIRA_PER_QUOTE = 50_000;
export function assetPrice(naira: number, units: number) {
  const kobo = Math.round(naira * 100);
  if (!Number.isSafeInteger(kobo) || kobo <= 0) throw new RequestError(400, "Invalid amount");
  const scale = BigInt(NAIRA_PER_QUOTE * 100);
  return String((BigInt(kobo) * BigInt(units) + scale - 1n) / scale);
}

const sandboxPhone = /^(08011111111|201000000000|[345]0{11})$/;
const compactPhone = (value: string) => value.replace(/[\s()-]/g, "");

function internationalNumber(number: string, prefix: string | undefined) {
  if (sandboxPhone.test(number)) return number;
  if (!prefix || !/^[1-9]\d{0,2}$/.test(prefix)) throw new RequestError(502, "Country dialling code unavailable");
  const digits = number.replace(/^(\+|00)/, "");
  const explicit = digits !== number;
  if (explicit && !digits.startsWith(prefix)) throw new RequestError(400, "Phone number does not match the selected country");
  // A local number can itself start with the country code.
  const prefixed = explicit || (digits.startsWith(prefix) && digits.length >= prefix.length + 7);
  const local = (prefixed ? digits.slice(prefix.length) : digits).replace(/^0/, "");
  if (!/^[1-9]\d{6,}$/.test(local) || prefix.length + local.length > 15) {
    throw new RequestError(400, "Enter a valid international phone number");
  }
  return prefix + local;
}

export async function quote(provider: FulfillmentProvider, input: CreateOrderRequest, units: number) {
  checkQuery(input, true);
  const { country, category, productId, variationCode } = input;
  let { billersCode, phone } = input;
  billersCode = billersCode.trim();
  if (country !== "NG" && typeof phone === "string") phone = compactPhone(phone);
  if (typeof phone !== "string" || !/^\+?\d{7,15}$/.test(phone)) {
    throw new RequestError(400, "Enter a valid account and contact phone");
  }
  if (input.amount !== undefined && (typeof input.amount !== "number" || !Number.isFinite(input.amount))) {
    throw new RequestError(400, "Check the amount for this product");
  }
  const { product } = await provider.catalog(input);
  if (!product) throw new RequestError(400, "Unknown product");
  if (product.serviceID === "foreign-airtime") {
    const prefix = (await provider.countries()).find(c => c.code === country)?.prefix;
    const recipient = compactPhone(billersCode);
    billersCode = internationalNumber(recipient, prefix);
    if (phone === recipient) phone = billersCode;
  } else if (product.accountLabel === "Phone number") {
    billersCode = compactPhone(billersCode);
    if (!/^\+?\d{7,15}$/.test(billersCode)) throw new RequestError(400, "Enter a valid recipient phone");
  }
  const extras: Record<string, string> = {};
  for (const field of product.fields) {
    const value = input.extras?.[field.key];
    if (!field.required && !value) continue;
    if (typeof value !== "string" || !value.trim() || value.length > 128 ||
        (field.type === "number" && !/^[1-9]\d{0,5}$/.test(value))) {
      throw new RequestError(400, "Check " + field.label);
    }
    const choices = field.optionsKey
      ? await provider.options({ key: field.optionsKey, parent: field.dependsOn && extras[field.dependsOn] })
      : field.options;
    if (choices && !choices.some(c => c.id === value)) throw new RequestError(400, "Check " + field.label);
    extras[field.key] = value.trim();
  }
  const renew = extras.subscription_type === "renew";
  const plan = product.variations.find(v => v.code === variationCode);
  if (!renew && (product.variations.length || variationCode !== undefined) && !plan) {
    throw new RequestError(400, "Select a listed plan");
  }
  // Smile takes a verified email's account ID or a direct sandbox test ID.
  const direct = product.serviceID === "smile-direct" && sandboxPhone.test(billersCode);
  const verified = product.verify && !direct ? await provider.verify(product, { ...input, billersCode }) : undefined;
  if (verified?.canVend === false) throw new RequestError(400, "This account cannot accept payment");
  if (renew && !verified?.renewalAmount) {
    throw new RequestError(400, "VTpass returned no renewal price. Choose a bouquet instead.");
  }
  if (renew && extras.quantity && extras.quantity !== "1") throw new RequestError(400, "Renew one month at a time");
  const value = renew ? verified?.renewalAmount : plan?.amount ?? input.amount;
  const flexible = !renew && !plan?.amount;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
      (flexible && (value < Math.max(plan?.min ?? product.min ?? 0, verified?.minAmount ?? 0) ||
        value > (plan?.max ?? product.max ?? Infinity) || Number(value.toFixed(2)) !== value))) {
    throw new RequestError(400, "Check the amount for this product");
  }
  if (verified?.accounts) {
    const id = input.extras?.accountId ?? verified.accounts[0]?.id;
    if (!id || !verified.accounts.some(a => a.id === id)) throw new RequestError(400, "Select a verified account");
    extras.accountId = id;
  }
  const quantity = Number(extras.quantity ?? 1);
  const amount = flexible && plan?.rate && plan.rate !== 1
    ? Math.ceil(value * plan.rate * 100) * quantity / 100 : Math.round(value * 100) * quantity / 100;
  return { country, category, productId, billersCode, phone, extras,
    serviceID: product.serviceID, productName: product.name, variationCode: renew ? undefined : plan?.code,
    label: renew ? verified?.currentBouquet ?? "Renewal" : plan?.name ?? product.name,
    amount, inputAmount: value, assetAmount: assetPrice(amount, units) };
}
