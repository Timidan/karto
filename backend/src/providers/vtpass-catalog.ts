import type { CountryInfo, Field, Product, Variation } from "../../../shared/contract.ts";
import { RequestError } from "../orders/store.ts";
import { assetPrice, type FulfillmentProvider } from "./provider.ts";

export type Row = Record<string, unknown>;
export function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new RequestError(502, "Unexpected VTpass catalogue response");
  return value.map(object);
}
export function textValue(...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== "string" && typeof value !== "number") continue;
    const s = String(value).trim();
    if (s && !/^(N\/A|null|undefined)$/i.test(s)) return s;
  }
}
function positive(value: unknown) {
  const n = Number(textValue(value)?.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function wrongBiller(data: Row) {
  return /^(true|1|yes)$/i.test(String(data.WrongBillersCode));
}

// Only pass customer-facing validation reasons through to the pay sheet.
export function accountError(response: Row) {
  const data = object(response.content);
  const reason = textValue(data.error, data.Error, data.message, data.reason,
    response.error, response.message, response.reason, response.content, response.response_description);
  const code = String(response.code);
  const unavailable = ["021", "022", "023", "024", "027", "028", "030", "083", "087", "401", "403"].includes(code) ||
    /auth|credential|api[-_ ]?key|secret|password|whitelist|access denied|forbidden|[sp]k_/i.test(reason ?? "");
  const rejected = wrongBiller(data) || ["011", "012", "026"].includes(code) ||
    /meter|smart\s*card|account|billers?\s*code|profile|customer|decoder|email|invalid number/i.test(reason ?? "");
  if (unavailable || !rejected) return Error("VTpass verification unavailable");
  if (!reason || /^(?:TRANSACTION SUCCESSFUL|BILLER CONFIRMED|SUCCESS)$/i.test(reason)) {
    return new RequestError(400, "VTpass could not verify this account");
  }
  return new RequestError(400, reason);
}

function variations(data: Row, foreign: boolean, units: number, sandboxRange: boolean): Variation[] {
  const content = object(data.content);
  const list = rows(content.variations ?? content.varations ?? data.content);
  return list.flatMap(v => {
    const code = String(v.variation_code ?? "");
    const flexible = sandboxRange || String(v.fixedPrice).toLowerCase() === "no" || ["airtime", "ewallet"].includes(code);
    const rate = foreign && !sandboxRange ? positive(v.variation_rate) : 1;
    const amount = flexible ? null : positive(foreign ? v.charged_amount : v.variation_amount);
    if (!code || (!amount && !(flexible && rate))) return [];
    return [{ code, name: String(v.name ?? code), amount: amount ?? null,
      ...(amount ? { assetAmount: assetPrice(amount, units) } : {
        rate, min: positive(v.min_amount ?? v.minimum_amount), max: positive(v.max_amount ?? v.maximum_amount),
      }) }];
  });
}

const shortNames: Record<string, string> = {
  dstv: "DStv", gotv: "GOtv", startimes: "StarTimes", showmax: "Showmax",
  jamb: "JAMB (UTME and Direct Entry)", waec: "WAEC result checker", "waec-registration": "WAEC registration",
  "ui-insure": "Third-party motor insurance", smsclone: "SMSclone",
};
function productName(id: string, raw: string) {
  if (shortNames[id]) return shortNames[id];
  const name = raw.trim().replace(/\s+(?:Airtime VTU|(?:Internet )?Data|Payment|Subscription)\b/gi, "")
    .replace(/\bGLO\b/g, "Glo").replace(/Electricity Distribution Company|Electric Disco/gi, "Electric")
    .replace(/^([A-Z]+)\s*-\s*(.+)$/, "$2 ($1)").replace(/\s*-\s*([A-Z]+)$/, " ($1)");
  if (name !== name.toUpperCase()) return name;
  return name.replace(/\b[A-Z]{4,}\b(?!\))/g, (word, index) =>
    index ? word.toLowerCase() : word[0] + word.slice(1).toLowerCase());
}

// International product types 1 and 4 are Mobile Top Up and Mobile Data.
const priority = (id: string) => id === "airtime" || id === "1" ? 0 : id === "data" || id === "4" ? 1 : 2;

// Discovery supplies the products and prices. These are the form rules absent from discovery.
type Form = { accountLabel: string; verify?: boolean; fields?: Field[]; amountOnly?: boolean };
const tv: Form = { accountLabel: "Smartcard number", verify: true, fields: [
  { key: "subscription_type", label: "Subscription", type: "select", required: true,
    options: [{ id: "renew", name: "Renew" }, { id: "change", name: "Change" }] },
  { key: "quantity", label: "Months (change only)", type: "number", required: false },
] };
const voucher: Form = { accountLabel: "Phone number", fields: [
  { key: "quantity", label: "Quantity", type: "number", required: false },
] };
const optionNames: Record<string, string> = {
  "engine-capacity": "Capacity", color: "Colour", brand: "VehicleMake", model: "VehicleModel", state: "State", lga: "LGA",
};
const vehicle: Field[] = [
  { key: "Insured_Name", label: "Owner name", type: "text", required: true },
  { key: "Chasis_Number", label: "Chassis number", type: "text", required: true },
  { key: "YearofMake", label: "Year of manufacture", type: "number", required: true },
  { key: "engine_capacity", label: "Engine capacity", type: "select", required: true, optionsKey: "engine-capacity" },
  { key: "vehicle_color", label: "Vehicle colour", type: "select", required: true, optionsKey: "color" },
  { key: "vehicle_make", label: "Make", type: "select", required: true, optionsKey: "brand" },
  { key: "vehicle_model", label: "Model", type: "select", required: true, optionsKey: "model", dependsOn: "vehicle_make" },
  { key: "state", label: "State", type: "select", required: true, optionsKey: "state" },
  { key: "lga", label: "LGA", type: "select", required: true, optionsKey: "lga", dependsOn: "state" },
];
const forms: Record<string, Form> = {
  "ui-insure": { accountLabel: "Plate number", fields: vehicle },
  smsclone: { accountLabel: "SMSclone username", amountOnly: true },
  waec: voucher, "waec-registration": voucher, spectranet: voucher,
  jamb: { accountLabel: "JAMB profile ID", verify: true },
  dstv: tv, gotv: tv,
  startimes: { accountLabel: "Smartcard or e-wallet number", verify: true },
  showmax: { accountLabel: "Phone number" },
  airtime: { accountLabel: "Phone number", amountOnly: true },
  "smile-direct": { accountLabel: "Smile email", verify: true },
  "electricity-bill": { accountLabel: "Meter number", verify: true, amountOnly: true,
    fields: [{ key: "type", label: "Meter type", type: "select", required: true,
      options: [{ id: "prepaid", name: "Prepaid" }, { id: "postpaid", name: "Postpaid" }] }] },
};

type Get = (path: string, params?: Record<string, string>) => Promise<Row>;
type Post = (path: string, data: Row) => Promise<Row>;
export function catalogApi(get: Get, post: Post, units: number):
    Pick<FulfillmentProvider, "countries" | "catalog" | "verify" | "options"> {
  async function countries(): Promise<CountryInfo[]> {
    const { content } = await get("get-international-airtime-countries");
    const countries = rows(object(content).countries ?? content).map(c => ({
      code: String(c.code), name: String(c.name), currency: String(c.currency), prefix: String(c.prefix).replace(/^\+/, ""),
    }));
    return [{ code: "NG", name: "Nigeria", prefix: "234", currency: "NGN" }, ...countries.filter(c => c.code !== "NG")];
  }

  return {
    countries,
    async catalog({ country = "NG", category, productId }) {
      const foreign = country !== "NG";
      const destination = foreign ? (await countries()).find(c => c.code === country) : undefined;
      if (foreign && !destination) throw new RequestError(400, "Unknown country");
      const types = foreign ? await get("get-international-airtime-product-types", { code: country })
        : await get("service-categories");
      const categories = rows(types.content).map(c => ({
        id: String(foreign ? c.product_type_id : c.identifier), name: String(c.name),
      })).sort((a, b) => priority(a.id) - priority(b.id));
      if (!category) return { categories, products: [] };
      if (!categories.some(c => c.id === category)) throw new RequestError(400, "Unknown category");
      const services = foreign ? await get("get-international-airtime-operators", { code: country, product_type_id: category })
        : await get("services", { identifier: category });
      const items = rows(services.content).filter(s => foreign || s.serviceID !== "foreign-airtime");
      const products = items.map(p => {
        const id = String(foreign ? p.operator_id : p.serviceID);
        const image = textValue(p.image, p.operator_image);
        return { id, serviceID: foreign ? "foreign-airtime" : id, name: productName(id, String(p.name)),
          image: image?.startsWith("https://") ? image : undefined };
      });
      if (!productId) return { categories, products };
      const index = products.findIndex(p => p.id === productId);
      const item = items[index], summary = products[index];
      if (!item || !summary) throw new RequestError(400, "Unknown product");
      const { serviceID } = summary;
      const form = forms[serviceID] ?? forms[category];
      const needsPlan = !form?.amountOnly;
      const data = needsPlan ? await get("service-variations", { serviceID,
        ...(foreign && { operator_id: productId, product_type_id: category }) }) : null;
      const raw = object(data?.content);
      // The sandbox can return the same unpriced world list for every operator.
      const unpriced = foreign && rows(raw.variations ?? raw.varations ?? data?.content)
        .every(v => Number(v.variation_amount) === 0 && !positive(v.charged_amount) && !positive(v.variation_rate));
      let plans = data ? variations(data, foreign, units, unpriced) : [];
      let limits = item;
      if (unpriced) {
        const airtime = await get("services", { identifier: "airtime" });
        const range = rows(airtime.content).find(s => s.serviceID === serviceID && s.product_type === "flexible");
        if (!range || !positive(range.maximum_amount)) throw new RequestError(502, "No foreign airtime price available");
        limits = range;
        const kind = categories.find(c => c.id === category)!.name;
        if (/data/i.test(kind)) plans = plans.filter(v => /\b(?:data|internet)\b|\d\s*[GM]B\b/i.test(v.name));
        if (/top up/i.test(kind)) {
          const matching = plans.filter(v => v.name.includes(destination!.currency));
          plans = matching.length ? matching : plans.filter(v => /mobile top up/i.test(v.name));
        }
      }
      if (needsPlan && !plans.length) throw new RequestError(502, "VTpass returned no priced plans for this product");
      const product: Product = { ...summary, accountLabel: form?.accountLabel ?? "Phone number", verify: !!form?.verify,
        fields: form?.fields ?? [], amountCurrency: unpriced ? "NGN" : destination?.currency ?? "NGN", variations: plans,
        pricingNote: unpriced ? "Sandbox only. Enter a naira amount. VTpass supplies no country-specific price or delivery value." : undefined,
        min: positive(limits.minimium_amount ?? limits.minimum_amount), max: positive(limits.maximum_amount) };
      return { categories, products, product };
    },
    async verify(product, input) {
      const billersCode = input.billersCode.trim();
      const { serviceID } = product;
      const smile = serviceID === "smile-direct";
      const typeField = product.fields.find(field => field.key === "type");
      const type = serviceID === "jamb" ? input.variationCode : typeField && input.extras?.type;
      if (serviceID === "jamb" && !product.variations.some(v => v.code === type)) {
        throw new RequestError(400, "Select an exam before verification");
      }
      if (typeField && !typeField.options?.some(o => o.id === type)) throw new RequestError(400, "Select the meter type");
      const response = await post(smile ? "merchant-verify/smile/email" : "merchant-verify", { serviceID, billersCode, type });
      const data = object(response.content);
      if (!["000", "020"].includes(String(response.code)) || !data.Customer_Name || wrongBiller(data)) {
        throw accountError(response);
      }
      const accounts = smile ? rows(object(data.AccountList).Account).map(a => ({
        id: String(a.AccountId), name: String(a.FriendlyName ?? a.AccountId),
      })) : undefined;
      const vend = textValue(data.Can_Vend)?.toLowerCase();
      return { customerName: String(data.Customer_Name), accounts, address: textValue(data.Address),
        currentBouquet: textValue(data.Current_Bouquet), renewalAmount: positive(data.Renewal_Amount),
        dueDate: textValue(data.Due_Date), minAmount: positive(data.Min_Purchase_Amount) ?? positive(data.Minimum_Amount),
        canVend: vend ? ["yes", "true", "1"].includes(vend) : typeof data.Can_Vend === "boolean" ? data.Can_Vend : undefined };
    },
    async options({ key, parent }) {
      if (typeof key !== "string" || !Object.hasOwn(optionNames, key)) throw new RequestError(400, "Unknown option");
      const dependent = key === "lga" || key === "model";
      if (dependent && (typeof parent !== "string" || !/^\d{1,8}$/.test(parent))) {
        throw new RequestError(400, "Select the parent option first");
      }
      const path = "universal-insurance/options/" + key + (dependent ? "/" + parent : "");
      const { content } = await get(path);
      // Sandbox wraps dependent lists in a serialized response object.
      const list = rows(object(content).original ?? content);
      const prefix = optionNames[key]!;
      return list.map(item => ({ id: String(item[prefix + "Code"]), name: String(item[prefix + "Name"]) }));
    },
  };
}
