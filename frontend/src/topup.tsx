import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import NumberFlow from "@number-flow/react";
import { motion } from "motion/react";
import { AddressBook, CaretDown } from "@phosphor-icons/react";
import { PickSheet, Picker } from "./shell.tsx";
import type { CatalogResponse, Choice, CountryInfo, Field, Product, ProviderMode, Variation, VerifyResponse } from "./api.ts";
import { api, ckb } from "./api.ts";
import { accountKind, brandOf, ckbFormat, ckbText, detectNetwork, digits, money, naira, planName, planParts, planTab, prettyAccount, symbol, testAccounts } from "./format.ts";
import { buzz } from "./headsup.tsx";
import { ProductMark, SNAP, Swap, Track } from "./ui.tsx";

export type Pick = {
  country: string; category: string; product: Product; variation: Variation | null;
  amount?: number; // what the buyer typed, in product.amountCurrency
  billersCode: string; phone: string; extras: Record<string, string>;
  customer: VerifyResponse | null; totalNGN: number; assetAmount: string; what: string;
};
export type Again = { category: string; productId: string; billersCode: string; phone: string; variationCode?: string; amount?: number; extras?: Record<string, string> };

// Catalogue answers rarely change; one request per view keeps switching tabs instant.
const cache = new Map<string, Promise<CatalogResponse>>();
export function catalog(country: string, category?: string, productId?: string) {
  const key = [country, category, productId].join("|");
  if (!cache.has(key)) cache.set(key, api.catalog(country, category, productId).catch(e => { cache.delete(key); throw e; }));
  return cache.get(key)!;
}
function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[]) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!load) return;
    let live = true;
    setError(null);
    load().then(v => live && setValue(v), e => live && setError(e.message));
    return () => { live = false; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return [value, error] as const;
}

const SUGGESTED: Record<string, number[]> = {
  airtime: [100, 200, 500, 1000, 2000, 5000],
  "electricity-bill": [1000, 2000, 5000, 10000, 20000, 50000],
};
const MOBILE = /airtime|data|mobile/i;

export function TopUp({ country, category, mode, onPay, again }: {
  country: CountryInfo; category: string; mode: ProviderMode | null; onPay: (p: Pick) => void; again?: Again | null;
}) {
  const sandbox = mode === "vtpass_sandbox";
  const [root] = useLoad(() => catalog(country.code), [country.code]);
  const cat = root?.categories.some(c => c.id === category) ? category : root?.categories[0]?.id ?? null;
  const catName = root?.categories.find(c => c.id === cat)?.name ?? "";
  const mobile = MOBILE.test(`${cat} ${catName}`);
  const [list, listError] = useLoad(cat ? () => catalog(country.code, cat) : null, [country.code, cat]);

  const [phone, setPhone] = useState(again?.phone ?? "");
  // Health arrives after the first render; in the sandbox start on the number that delivers.
  useEffect(() => { if (sandbox && !again) setPhone(p => p || "08011111111"); }, [sandbox]); // eslint-disable-line react-hooks/exhaustive-deps
  const [chosen, setChosen] = useState<string | null>(again?.productId ?? null);
  const products = list?.products ?? [];
  const detected = country.code === "NG" && mobile ? detectNetwork(phone) : null;
  const pid = (chosen && products.some(p => p.id === chosen) ? chosen : null)
    ?? products.find(p => detected && brandOf(p.serviceID, p.name) === detected)?.id ?? products[0]?.id ?? null;
  const [full, fullError] = useLoad(cat && pid ? () => catalog(country.code, cat, pid) : null, [country.code, cat, pid]);
  const product = full?.product?.id === pid ? full.product : null;
  const unitsPerNaira = root?.unitsPerNaira ?? 0;

  const kind = product ? accountKind(product.accountLabel) : "other";
  const phoneAccount = product ? kind === "phone" : mobile;
  const [account, setAccount] = useState(again?.billersCode ?? "");
  const [extras, setExtras] = useState<Record<string, string>>(again?.extras ?? {});
  const [code, setCode] = useState<string | null>(again?.variationCode ?? null);
  const [typed, setTyped] = useState(again?.amount ? String(again.amount) : "");
  const [allPlans, setAllPlans] = useState(false);
  const amountsRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLInputElement>(null);
  const ring = useId();

  // A new product starts from its own defaults; a sandbox account starts on the number that delivers.
  const first = useRef(true);
  useEffect(() => {
    if (!product) return;
    if (first.current && again) { first.current = false; return; }
    first.current = false;
    const defaults: Record<string, string> = {};
    for (const f of product.fields) if (f.type === "select" && f.options?.length) defaults[f.key] = f.options[0]!.id;
    setExtras(defaults); setCode(null); setTyped(""); setAllPlans(false);
    if (!phoneAccount) setAccount(sandbox ? testAccounts(kind, defaults.type)[0]?.value ?? "" : "");
  }, [product?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const billersCode = phoneAccount ? phone : account;
  const renew = extras.subscription_type === "renew";
  const variations = product?.variations ?? [];
  const variation = variations.find(v => v.code === code) ?? (variations.length === 1 ? variations[0]! : null);
  const [customer, setCustomer] = useState<VerifyResponse | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    setCustomer(null); setVerifyError(null);
    if (!product?.verify || billersCode.trim().length < 6) return;
    let live = true;
    setChecking(true);
    const t = setTimeout(() => {
      api.verify({ country: country.code, category: cat!, productId: product.id, billersCode, extras, variationCode: variation?.code })
        .then(r => {
          if (!live) return;
          if (r.canVend === false) return setVerifyError("This account can't be paid right now.");
          setCustomer(r);
          // Smile: one email can hold several accounts; the first is the usual pick.
          if (r.accounts?.length) setExtras(x => ({ ...x, accountId: x.accountId || r.accounts![0]!.id }));
        })
        .catch(e => live && setVerifyError(e.message))
        .finally(() => live && setChecking(false));
    }, 450);
    return () => { live = false; clearTimeout(t); setChecking(false); };
  }, [product?.id, billersCode, extras.type, extras.subscription_type, variation?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  // Price: a plan with a set price, a renewal, or an amount the buyer types. A plan without a price
  // (foreign plans, "any amount" plans) takes a typed amount, converted to naira at the plan's rate.
  const showPlans = !renew && (variations.length > 1 || variations[0]?.amount != null);
  const needsAmount = !renew && (!variations.length || variation?.amount === null);
  const quantity = Math.max(1, Number(extras.quantity) || 1);
  const amount = Number(typed) || 0;
  const min = Math.max(variation?.min ?? product?.min ?? 0, customer?.minAmount ?? 0);
  const max = variation?.max ?? product?.max ?? Infinity;
  const totalNGN = renew ? customer?.renewalAmount ?? 0
    : needsAmount ? amount * (variation?.rate ?? 1) : (variation?.amount ?? 0) * quantity;
  const outOfRange = needsAmount && amount > 0 && (amount < min || amount > max);
  const assetAmount = String(Math.ceil(totalNGN * unitsPerNaira));
  const missing = product?.fields.some(f => f.required && !extras[f.key]);
  const ready = !!product && totalNGN > 0 && !outOfRange && !missing && digits(phone).length >= (country.code === "NG" ? 10 : 7)
    && billersCode.trim().length > 0 && (!product.verify || !!customer) && (!showPlans || !!variation)
    && (!customer?.accounts?.length || !!extras.accountId);

  const suggested = needsAmount && !variations.length ? (SUGGESTED[mobile ? "airtime" : cat ?? ""] ?? []).filter(n => n >= min && n <= max) : [];
  const what = renew ? `Renew ${customer?.currentBouquet ?? "subscription"}`
    : needsAmount ? (amount ? money(product?.amountCurrency ?? "NGN", amount) : "") : variation ? planName(variation.name) : "";
  const shownPlans = allPlans || variations.length <= 8 ? variations : variations.slice(0, 8);
  // Data plans whose names carry a size go in tiles grouped by validity; bouquets and the rest stay a list.
  const tiled = variations.length > 1 && variations.filter(v => planParts(v.name).size).length * 2 >= variations.length;

  function pay() {
    if (!ready || !product) return;
    buzz(15);
    onPay({ country: country.code, category: cat!, product, variation: renew ? null : variation,
      amount: renew ? customer?.renewalAmount : needsAmount ? amount : undefined,
      billersCode, phone, extras, customer, totalNGN, assetAmount, what });
  }

  const accountField = (
    <AccountInput label={product?.accountLabel ?? "Phone number"} value={phoneAccount ? phone : account} inputRef={accountRef}
      onChange={phoneAccount ? setPhone : setAccount} phone={phoneAccount} prefix={country.code === "NG" ? null : country.prefix}
      samples={sandbox && product ? testAccounts(phoneAccount ? "phone" : kind, extras.type) : []} />
  );

  return (
    <div className="topup">
      {mobile ? (
        <Recipient products={products} value={pid} detected={detected} phone={phone} onPhone={setPhone} inputRef={accountRef}
          onProvider={id => { buzz(8); setChosen(id); }} prefix={country.code === "NG" ? null : country.prefix}
          samples={sandbox && product ? testAccounts("phone", extras.type) : []} />
      ) : (
        <Providers products={products} value={pid} detected={detected} ring={ring} loading={!list && !listError}
          onChange={id => { buzz(8); setChosen(id); }} />
      )}
      {(listError || fullError) && <p className="field-error" role="alert">{listError ?? fullError}</p>}

      {product?.fields.filter(f => f.key !== "quantity").map(f => (
        <FieldInput key={f.key} field={f} value={extras[f.key] ?? ""} parent={f.dependsOn ? extras[f.dependsOn] : undefined}
          onChange={v => setExtras(x => ({ ...x, [f.key]: v, ...(product.fields.filter(d => d.dependsOn === f.key).reduce((o, d) => ({ ...o, [d.key]: "" }), {})) }))} />
      ))}

      {!mobile && product && accountField}

      {product?.verify && (
        <p className="verified" aria-live="polite">
          {checking ? <span className="muted">Checking the {product.accountLabel.toLowerCase()}…</span>
            : verifyError ? <span className="field-error">{verifyError}</span>
            : customer ? <><strong>{customer.customerName}</strong>{[customer.address, customer.currentBouquet && `On ${customer.currentBouquet}`, customer.dueDate && `Due ${dueDay(customer.dueDate)}`].filter(Boolean).map(t => <span key={t} className="muted">{t}</span>)}</>
            : null}
        </p>
      )}

      {customer?.accounts && customer.accounts.length > 1 && (
        <FieldInput field={{ key: "accountId", label: "Account", type: "select", required: true, options: customer.accounts }}
          value={extras.accountId ?? ""} onChange={v => setExtras(x => ({ ...x, accountId: v }))} />
      )}

      {product && (showPlans || needsAmount) && (
        <div ref={amountsRef} className="price">
          {showPlans && tiled && <PlanTiles key={product.id} variations={variations} value={variation?.code ?? null} ring={ring} onChange={c => { buzz(8); setCode(c); }} />}
          {showPlans && !tiled && variations.length > 30 && (
            <Picker label="Plan" value={variation?.code ?? ""} placeholder={`Choose from ${variations.length} plans`} onChange={setCode}
              options={variations.map(v => ({ value: v.code, label: planName(v.name), sub: v.amount === null ? undefined : naira(v.amount) }))} />
          )}
          {showPlans && !tiled && variations.length <= 30 && (
            <div className={variations.length <= 6 ? "plans" : "plan-list"} role="radiogroup" aria-label="Plan">
              {shownPlans.map(v => (
                <motion.button key={v.code} type="button" role="radio" aria-checked={v.code === variation?.code} className="amount" whileTap={{ scale: 0.97 }}
                  onClick={() => { buzz(8); setCode(v.code); }}>
                  {v.code === variation?.code && <motion.span layoutId={`${ring}-plan`} layoutDependency={variation?.code} className="ring" style={{ borderRadius: 10 }} transition={SNAP} />}
                  <span className="plan-size">{planName(v.name)}</span>
                  {v.amount !== null && <span className="plan-price">{naira(v.amount)}</span>}
                </motion.button>
              ))}
              {shownPlans.length < variations.length && (
                <button type="button" className="btn-quiet more" onClick={() => setAllPlans(true)}>All {variations.length} plans <CaretDown size={14} aria-hidden /></button>
              )}
            </div>
          )}
          {needsAmount && (
            <label className="field">
              <span className="field-label">Amount{product.amountCurrency !== "NGN" && ` in ${product.amountCurrency}`}</span>
              <span className="phone">
                <span className="dial">{symbol(product.amountCurrency).trim()}</span>
                <input inputMode="decimal" value={typed} placeholder={min ? `${min.toLocaleString("en-US")} or more` : "0"}
                  onChange={e => setTyped(e.target.value.replace(/[^\d.]/g, ""))} aria-invalid={outOfRange} />
              </span>
              {outOfRange && <span className="field-error">Between {money(product.amountCurrency, min)} and {Number.isFinite(max) ? money(product.amountCurrency, max) : "any amount"}.</span>}
              {product.amountCurrency !== "NGN" && amount > 0 && <span className="muted small">{naira(totalNGN)}</span>}
              {product.pricingNote && <span className="muted small">{product.pricingNote}</span>}
            </label>
          )}
          {suggested.length > 0 && (
            <div className="amounts" role="radiogroup" aria-label="Amount">
              {suggested.map(n => (
                <motion.button key={n} type="button" role="radio" aria-checked={amount === n} className="amount" whileTap={{ scale: 0.97 }}
                  onClick={() => { buzz(8); setTyped(String(n)); }}>
                  {amount === n && <motion.span layoutId={`${ring}-amt`} layoutDependency={amount} className="ring" style={{ borderRadius: 10 }} transition={SNAP} />}
                  <span className="amount-local">{naira(n)}</span>
                  <span className="muted">{ckbText(ckb(String(Math.ceil(n * unitsPerNaira))))}</span>
                </motion.button>
              ))}
            </div>
          )}
        </div>
      )}
      {renew && customer?.renewalAmount && <p className="kv"><span className="muted">Renewal</span>{naira(customer.renewalAmount)}</p>}
      {renew && customer && !customer.renewalAmount && (
        <p className="field-error" role="alert">{product?.name ?? "The provider"} gave no renewal price for this card. Choose Change to pick a plan.</p>
      )}

      {/* TV months only apply to a plan change; a renewal is one period at the verified price. */}
      {!renew && product?.fields.filter(f => f.key === "quantity").map(f => (
        <FieldInput key={f.key} field={{ ...f, label: f.label.replace(/\s*\(change only\)/i, "") }} value={extras.quantity ?? ""}
          onChange={v => setExtras(x => ({ ...x, quantity: v }))} />
      ))}

      {product && !phoneAccount && (
        <AccountInput label="Phone for the receipt" value={phone} onChange={setPhone} phone prefix={null} samples={[]} />
      )}

      {/* Portalled: the page slides in on a transform, which would pin a fixed bar to the page instead of the screen. */}
      {createPortal(<div className="paybar">
        <p className="sentence" aria-live="polite">
          {product && what ? (
            <>
              <button type="button" onClick={() => amountsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                <Swap k={what}>{what}</Swap>
              </button>{" "}
              <Swap k={product.id}>{product.name}</Swap> {mobile ? "to" : "for"}{" "}
              <button type="button" onClick={() => accountRef.current?.focus()}>{billersCode ? prettyAccount(billersCode) : product.accountLabel.toLowerCase()}</button>
            </>
          ) : (
            <span className="muted">{product ? (showPlans && !variation ? "Pick a plan" : "Enter an amount") : "Pick a provider"}</span>
          )}
        </p>
        <motion.button className="btn btn-primary" disabled={!ready} whileTap={ready ? { scale: 0.97 } : undefined} onClick={pay}>
          Pay{totalNGN > 0 && <> <NumberFlow value={ckb(assetAmount)} locales="en-US" format={ckbFormat(ckb(assetAmount))} /> CKB</>}
        </motion.button>
      </div>, document.body)}
    </div>
  );
}

function AccountInput({ label, value, onChange, phone, prefix, samples, inputRef }: {
  label: string; value: string; onChange: (v: string) => void; phone: boolean; prefix: string | null;
  samples: { label: string; value: string }[]; inputRef?: React.Ref<HTMLInputElement>;
}) {
  const email = /e-?mail/i.test(label);
  return (
    <div className="field">
      <label className="field">
        <span className="field-label">{label}</span>
        <span className="phone">
          {prefix && <span className="dial">+{prefix}</span>}
          <input ref={inputRef} type={phone ? "tel" : email ? "email" : "text"} inputMode={email ? "email" : "numeric"} autoComplete={phone ? "tel-national" : email ? "email" : "off"} value={value}
            onChange={e => onChange(e.target.value)} />
          {phone && "contacts" in navigator && (
            <button type="button" className="icon-btn" aria-label="Pick from contacts" onClick={async () => {
              // Contact Picker API: Android Chrome only, so the button hides elsewhere.
              const [c] = await (navigator as any).contacts.select(["tel"]).catch(() => []);
              if (c?.tel?.[0]) onChange(c.tel[0]);
            }}><AddressBook size={20} aria-hidden /></button>
          )}
        </span>
      </label>
      <Samples samples={samples} value={value} onChange={onChange} />
    </div>
  );
}

function Samples({ samples, value, onChange }: { samples: { label: string; value: string }[]; value: string; onChange: (v: string) => void }) {
  if (!samples.length) return null;
  return (
    <div className="samples" role="group" aria-label="Test numbers">
      <span className="muted">Test numbers</span>
      {samples.map(s => (
        <button key={s.label} type="button" aria-pressed={digits(value) === s.value} onClick={() => { buzz(8); onChange(s.value); }}>{s.label}</button>
      ))}
    </div>
  );
}

/** Airtime and data: the network mark and the number share one row; the mark opens the network list. */
function Recipient({ products, value, detected, phone, onPhone, onProvider, prefix, samples, inputRef }: {
  products: { id: string; name: string; serviceID: string; image?: string }[]; value: string | null; detected: string | null;
  phone: string; onPhone: (v: string) => void; onProvider: (id: string) => void; prefix: string | null;
  samples: { label: string; value: string }[]; inputRef?: React.Ref<HTMLInputElement>;
}) {
  const [open, setOpen] = useState(false);
  const p = products.find(x => x.id === value);
  const brand = p ? brandOf(p.serviceID, p.name) : null;
  return (
    <div className="field">
      <div className="recipient">
        <button type="button" className="recipient-net" aria-label={`Network: ${p?.name ?? "loading"}`} disabled={products.length < 2}
          onClick={() => { buzz(8); setOpen(true); }}>
          {p ? (
            // Remounts when the typed prefix first names this network, so the mark pops once to say "detected".
            <motion.span key={detected === brand ? `detected-${brand}` : `idle-${brand}`} initial={detected === brand ? { scale: 0.6, rotate: -12 } : false}
              animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 500, damping: 14 }} style={{ display: "inline-flex" }}>
              <ProductMark brand={brand!} name={p.name} image={p.image} size={34} />
            </motion.span>
          ) : <span className="skeleton" style={{ width: 34, height: 34, borderRadius: "50%" }} />}
          {products.length > 1 && <CaretDown size={14} aria-hidden />}
        </button>
        {prefix && <span className="dial">+{prefix}</span>}
        <input ref={inputRef} type="tel" inputMode="numeric" autoComplete="tel-national" aria-label="Phone number" placeholder="Phone number"
          value={phone} onChange={e => onPhone(e.target.value)} />
        {"contacts" in navigator && (
          <button type="button" className="icon-btn" aria-label="Pick from contacts" onClick={async () => {
            const [c] = await (navigator as any).contacts.select(["tel"]).catch(() => []);
            if (c?.tel?.[0]) onPhone(c.tel[0]);
          }}><AddressBook size={22} aria-hidden /></button>
        )}
      </div>
      <Samples samples={samples} value={phone} onChange={onPhone} />
      <PickSheet open={open} onOpenChange={setOpen} label="Network" value={value ?? ""} onChange={onProvider}
        options={products.map(x => ({ value: x.id, label: x.name, mark: <ProductMark brand={brandOf(x.serviceID, x.name)} name={x.name} image={x.image} size={32} /> }))} />
    </div>
  );
}

const TABS = ["Daily", "Weekly", "Monthly", "Longer"] as const;
/** Data plans as tiles (size, validity, price) under validity tabs; plans with no readable validity are under All. */
function PlanTiles({ variations, value, ring, onChange }: { variations: Variation[]; value: string | null; ring: string; onChange: (code: string) => void }) {
  const items = variations.map(v => { const p = planParts(v.name); return { v, p, tab: planTab(p.days) }; });
  const tabs = [...TABS.filter(t => items.some(i => i.tab === t)), "All"];
  // Opens on the chosen plan's tab, so Send again lands where its plan is; otherwise on the fullest tab.
  const fullest = TABS.reduce<string>((best, t) => items.filter(i => i.tab === t).length > items.filter(i => i.tab === best).length ? t : best, "All");
  const [tab, setTab] = useState<string>(() => items.find(i => i.v.code === value)?.tab ?? (fullest === "All" ? tabs[0]! : fullest));
  const [more, setMore] = useState(false);
  const inTab = items.filter(i => tab === "All" || i.tab === tab).sort((a, b) => (a.v.amount ?? 0) - (b.v.amount ?? 0));
  const shown = more ? inTab : inTab.slice(0, 12);
  return (
    <div className="plan-tiles">
      {tabs.length > 1 && (
        <div className="track-scroll">
          <Track label="Validity" value={tab} onChange={t => { setTab(t); setMore(false); }} options={tabs.map(t => ({ value: t, label: t }))} />
        </div>
      )}
      <div className="tiles" role="radiogroup" aria-label="Plan">
        {shown.map(({ v, p }) => (
          <motion.button key={v.code} type="button" role="radio" aria-checked={v.code === value} className="tile" whileTap={{ scale: 0.96 }} onClick={() => onChange(v.code)}>
            {v.code === value && <motion.span layoutId={`${ring}-tile`} layoutDependency={value} className="ring" style={{ borderRadius: 12 }} transition={SNAP} />}
            {p.size ? <span className="tile-size">{p.size}</span> : <span className="tile-name">{planName(v.name)}</span>}
            {p.size && <span className="tile-days">{p.validity ?? (planName(v.name).replace(p.size, "").replace(/^[\s·&+-]+/, "") || "\u00a0")}</span>}
            {v.amount !== null && <span className="tile-price">{naira(v.amount)}</span>}
          </motion.button>
        ))}
      </div>
      {shown.length < inTab.length && (
        <button type="button" className="btn-quiet more" onClick={() => setMore(true)}>All {inTab.length} plans <CaretDown size={14} aria-hidden /></button>
      )}
    </div>
  );
}

function Providers({ products, value, detected, ring, loading, onChange }: {
  products: { id: string; name: string; serviceID: string; image?: string }[]; value: string | null; detected: string | null;
  ring: string; loading: boolean; onChange: (id: string) => void;
}) {
  if (loading) return <span className="skeleton" style={{ width: 220, height: 52 }} />;
  if (!products.length) return null;
  if (products.length === 1) {
    const p = products[0]!;
    return <p className="network single"><ProductMark brand={brandOf(p.serviceID, p.name)} name={p.name} image={p.image} size={36} /><span>{p.name}</span></p>;
  }
  if (products.length > 6) {
    return (
      <Picker label="Provider" value={value ?? ""} onChange={onChange}
        options={products.map(p => ({ value: p.id, label: p.name, mark: <ProductMark brand={brandOf(p.serviceID, p.name)} name={p.name} image={p.image} size={32} /> }))} />
    );
  }
  return (
    <div className="networks" role="radiogroup" aria-label="Provider">
      {products.map(p => {
        const brand = brandOf(p.serviceID, p.name);
        return (
          <motion.button key={p.id} type="button" role="radio" aria-checked={p.id === value} className="network" whileTap={{ scale: 0.95 }} onClick={() => onChange(p.id)}>
            <span className="network-mark">
              {p.id === value && <motion.span layoutId={`${ring}-net`} layoutDependency={value} className="ring" style={{ borderRadius: 999 }} transition={SNAP} />}
              {/* Remounts when the typed prefix first names this network, so the mark pops once to say "detected". */}
              <motion.span key={detected === brand ? "detected" : "idle"} initial={detected === brand ? { scale: 0.6, rotate: -12 } : false}
                animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 500, damping: 14 }} style={{ display: "inline-flex" }}>
                <ProductMark brand={brand} name={p.name} image={p.image} size={44} />
              </motion.span>
            </span>
            <span className="network-name">{p.name}</span>
          </motion.button>
        );
      })}
    </div>
  );
}

function FieldInput({ field, value, parent, onChange }: { field: Field; value: string; parent?: string; onChange: (v: string) => void }) {
  const remote = field.type === "select" && !field.options && !!field.optionsKey && (!field.dependsOn || !!parent);
  const [loaded] = useLoad(remote ? () => api.options(field.optionsKey!, parent).then(r => r.options) : null, [field.optionsKey, parent]);
  const options: Choice[] = field.options ?? loaded ?? [];
  if (field.type === "select" && field.options && field.options.length <= 3) {
    return <Track label={field.label} value={value} onChange={onChange} options={field.options.map(o => ({ value: o.id, label: o.name }))} />;
  }
  if (field.type === "select") {
    return <Picker label={field.label} value={value} onChange={onChange} disabled={!options.length}
      placeholder={field.dependsOn && !parent ? "Choose the one above first" : options.length ? "Choose" : "Loading…"}
      options={options.map(o => ({ value: o.id, label: o.name }))} />;
  }
  return (
    <label className="field">
      <span className="field-label">{field.label}</span>
      {(
        <span className="phone">
          <input type={field.type === "number" ? "text" : field.type} inputMode={field.type === "number" ? "numeric" : undefined} value={value}
            onChange={e => onChange(field.type === "number" ? digits(e.target.value) : e.target.value)} />
        </span>
      )}
    </label>
  );
}

// VTpass sends dates like 2025-02-06T00:00:00; show the day only, and pass anything else through.
const dueDay = (raw: string) => {
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
