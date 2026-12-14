const SYMBOL: Record<string, string> = { NGN: "₦", KES: "KSh ", GHS: "GH₵", ZAR: "R ", USD: "$" };

export const symbol = (currency: string) => SYMBOL[currency] ?? `${currency} `;
export const money = (currency: string, amount: number) =>
  `${symbol(currency)}${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
export const naira = (amount: number) => money("NGN", amount);
/** A plan's name ("1 GB"), else the naira amount; a flexible purchase's label is only the product name. */
export const orderWhat = (o: { label: string; productName: string; amount: number }) =>
  o.label && o.label !== o.productName ? planName(o.label) : naira(o.amount);

// Under 1 CKB keeps four places, so a ₦100 top-up doesn't read "0 CKB".
export const ckbFormat = (value: number) => ({ maximumFractionDigits: value < 1 ? 4 : 2 });
export const ckbText = (value: number) => `${value.toLocaleString("en-US", ckbFormat(value))} CKB`;

export const digits = (raw: string) => raw.replace(/\D/g, "");

// VTpass's category names are long ("Electricity Bill"); the track shows the word people use.
const SHORT: Record<string, string> = {
  airtime: "Airtime", data: "Data", "electricity-bill": "Electricity", "tv-subscription": "TV",
  education: "Education", insurance: "Insurance", "other-services": "Other",
  "mobile top up": "Airtime", "mobile data": "Data",
};
export const shortCategory = (c: { id: string; name: string }) => SHORT[c.id] ?? SHORT[c.name.toLowerCase()] ?? c.name;

// Nigerian prefixes. Ported numbers keep their old prefix, so the network stays a choice.
const NG_PREFIX: Record<string, string> = {};
const add = (brand: string, list: string) => list.split(" ").forEach(p => { NG_PREFIX[p] = brand; });
add("mtn", "0703 0704 0706 0707 0803 0806 0810 0813 0814 0816 0903 0906 0913 0916");
add("airtel", "0701 0708 0802 0808 0812 0901 0902 0904 0907 0912");
add("glo", "0705 0805 0807 0811 0815 0905 0915");
add("9mobile", "0809 0817 0818 0908 0909");

export function detectNetwork(raw: string): string | null {
  const d = digits(raw);
  const local0 = d.startsWith("234") ? `0${d.slice(3)}` : d.startsWith("0") ? d : `0${d}`;
  return NG_PREFIX[local0.slice(0, 4)] ?? null;
}

/** "mtn-data" → "mtn", "etisalat" → "9mobile". Airtime and data of one network share a mark. */
export function brandOf(serviceID: string, name = ""): string {
  const id = serviceID === "foreign-airtime" ? name.toLowerCase() : serviceID.toLowerCase();
  if (/etisalat|9mobile/.test(id)) return "9mobile";
  for (const b of ["mtn", "airtel", "glo", "dstv", "gotv", "startimes", "showmax"]) if (id.includes(b)) return b;
  return id.split(/[-\s]/)[0] ?? id;
}

/** "0801 111 1111" for Nigerian mobile numbers; anything else as typed. */
export function prettyAccount(raw: string): string {
  const d = digits(raw);
  return d.length === 11 && d.startsWith("0") ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : raw;
}

export type AccountKind = "phone" | "meter" | "smartcard" | "other";
export const accountKind = (label: string): AccountKind =>
  /phone/i.test(label) ? "phone" : /meter/i.test(label) ? "meter" : /smart ?card|iuc/i.test(label) ? "smartcard" : "other";

/** VTpass sandbox identifiers: in the sandbox the account itself decides the outcome. */
export function testAccounts(kind: AccountKind, meterType?: string): { label: string; value: string }[] {
  if (kind === "other") return [];
  const ok = kind === "phone" ? "08011111111" : kind === "smartcard" ? "1212121212"
    : meterType === "postpaid" ? "1010101010101" : "1111111111111";
  const fail = kind === "phone" ? "08000000001" : kind === "smartcard" ? "1234567890" : "1234567890123";
  // Meters and smartcards are checked before payment, so the sandbox's pending number stops there.
  return [{ label: "Delivers", value: ok }, ...(kind === "phone" ? [{ label: "Stays pending", value: "201000000000" }] : []), { label: "Fails", value: fail }];
}

// Plan names come as prose ("Airtel Data Bundle - 50 Naira - 25MB - 1Day", "Data 1GB + 100MB (1 day)").
// Pull out the size and how long it lasts so plans can sit in tiles grouped by validity.
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };
export type PlanParts = { size?: string; days?: number; validity?: string };
export function planParts(name: string): PlanParts {
  const size = name.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)\b/i);
  const span = name.match(/(\d+)\s*-?\s*(day|week|month|year)s?\b/i);
  const word = name.match(/\b(daily|weekly|monthly)\b/i);
  const days = span ? Number(span[1]) * UNIT_DAYS[span[2]!.toLowerCase()]!
    : word ? { daily: 1, weekly: 7, monthly: 30 }[word[1]!.toLowerCase() as "daily"]
    : undefined;
  const validity = span ? `${span[1]} ${span[2]!.toLowerCase()}${span[1] === "1" ? "" : "s"}`
    : word ? `1 ${{ daily: "day", weekly: "week", monthly: "month" }[word[1]!.toLowerCase() as "daily"]}` : undefined;
  return { size: size ? `${size[1]}${size[2]!.toUpperCase()}` : undefined, days, validity };
}
/** Tabs by how long a plan lasts; a plan with no readable validity is only under All. */
export const planTab = (days?: number) =>
  days === undefined ? null : days <= 1 ? "Daily" : days <= 7 ? "Weekly" : days <= 31 ? "Monthly" : "Longer";
/** "25MB · 1 day" when the name parses; otherwise the name without brand words and naira prices. */
export function planName(name: string) {
  const p = planParts(name);
  if (p.size && p.validity) return `${p.size} · ${p.validity}`;
  return name.replace(/^\s*(airtel|mtn|glo|9mobile)?\s*(data bundle|data)?\s*[-–]?\s*/i, "")
    .replace(/[-–]?\s*(\bN\s?\d[\d,]*|[\d,]+\s*Naira)\b/gi, "").replace(/\s*[-–]\s*$|^\s*[-–]\s*/g, "").replace(/\s{2,}/g, " ").trim() || name;
}
