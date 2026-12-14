import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUUpLeft, CaretDown } from "@phosphor-icons/react";
import type { Choice, CountryInfo, HealthResponse, Order, OrderDetail } from "./api.ts";
import { api, ckb, isEnded, mine } from "./api.ts";
import { ckbText, orderWhat, prettyAccount, shortCategory } from "./format.ts";
import { headsUp, HeadsUpHost } from "./headsup.tsx";
import { isHeld, OrdersPage, useMyOrders } from "./history.tsx";
import { OrderView } from "./order.tsx";
import { PaySheet } from "./pay.tsx";
import { AppBar, flag, HeaderLinks, Home, TabBar, WalletPage, type Tab } from "./shell.tsx";
import { catalog, TopUp, type Again, type Pick } from "./topup.tsx";
import { DrawnCheck, Logo } from "./ui.tsx";

// Every screen is a hash route, so the phone's back gesture moves between them instead of leaving Karto.
type Route = { tab: Tab } | { buy: string } | { order: string };
function parse(): Route {
  const h = location.hash;
  const order = h.match(/^#\/order\/([\w-]+)$/)?.[1];
  if (order) return { order };
  const buy = h.match(/^#\/buy\/([^/]+)$/)?.[1];
  if (buy) return { buy: decodeURIComponent(buy) };
  return { tab: h === "#/orders" ? "orders" : h === "#/wallet" ? "wallet" : "home" };
}
const routeKey = (r: Route) => "order" in r ? `order-${r.order}` : "buy" in r ? `buy-${r.buy}` : r.tab;

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [country, setCountry] = useState(() => localStorage.getItem("karto.country") || "NG");
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [categories, setCategories] = useState<Choice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [again, setAgain] = useState<Again | null>(null);
  const [route, setRoute] = useState<Route>(parse);
  const [snapshot, setSnapshot] = useState<OrderDetail | undefined>();
  const [heldNow, setHeldNow] = useState<Order[]>([]);
  const orderId = "order" in route ? route.order : null;
  const onScreen = useRef(orderId);
  onScreen.current = orderId;
  const steps = useRef(0); // pages Karto pushed, so Back can pop instead of piling entries

  useEffect(() => {
    const load = () => api.health().then(setHealth).catch(e => setError(e.message));
    load();
    const t = setInterval(load, 15000);
    const onHash = () => {
      const next = parse();
      setRoute(next);
      setSnapshot(s => s && "order" in next && s.order.id === next.order ? s : undefined);
    };
    addEventListener("hashchange", onHash);
    return () => { clearInterval(t); removeEventListener("hashchange", onHash); };
  }, []);

  useEffect(() => { api.countries().then(r => setCountries(r.countries)).catch(e => setError(e.message)); }, []);
  useEffect(() => {
    localStorage.setItem("karto.country", country);
    let live = true;
    setCategories(null);
    catalog(country).then(r => live && setCategories(r.categories), e => live && setError(e.message));
    return () => { live = false; };
  }, [country]);
  const info = countries.find(c => c.code === country) ?? { code: country, name: country, prefix: "", currency: "NGN" };

  // Watch paid orders until they end. Each ending gets one heads-up, unless its own screen already shows it.
  useEffect(() => {
    let live = true;
    let t: ReturnType<typeof setTimeout>;
    const load = async () => {
      const list = (await Promise.all(mine.ids().slice(0, 10).map(id => api.order(id).then(d => d.order).catch(() => null))))
        .filter((o): o is Order => !!o);
      if (!live) return;
      setHeldNow(list.filter(isHeld));
      for (const o of list) {
        // The order's own screen marks it seen once its replay reaches the end; leaving early still gets a heads-up.
        if (!isEnded(o) || !mine.watching().includes(o.id) || onScreen.current === o.id) continue;
        mine.unwatch(o.id);
        announce(o, () => open(o.id));
      }
      if (list.some(isHeld)) t = setTimeout(load, 1500);
    };
    load();
    return () => { live = false; clearTimeout(t); };
  }, [orderId]);

  const go = useCallback((hash: string) => {
    if (location.hash === hash) return;
    steps.current++;
    location.hash = hash;
  }, []);
  function back() {
    if (steps.current > 0) { steps.current--; history.back(); } else location.hash = "#/";
  }
  const open = useCallback((id: string, snap?: OrderDetail) => {
    setPick(null); setSnapshot(snap);
    // A paid order takes the buy page's place, so Back from it goes home rather than to a filled form.
    if (location.hash.startsWith("#/buy/")) location.replace(`#/order/${id}`); else go(`#/order/${id}`);
  }, [go]);
  const tab = (t: Tab) => { steps.current = 0; location.hash = t === "home" ? "#/" : `#/${t}`; };
  const buy = (category: string) => { setAgain(null); go(`#/buy/${encodeURIComponent(category)}`); };

  function sendAgain(o: Order) {
    setAgain({ category: o.category, productId: o.productId, billersCode: o.billersCode, phone: o.phone,
      variationCode: o.variationCode, amount: o.inputAmount, extras: o.extras });
    if (o.country !== country) setCountry(o.country);
    go(`#/buy/${encodeURIComponent(o.category)}`);
  }

  const recent = useMyOrders(routeKey(route))?.filter(o => !isHeld(o)).slice(0, 10) ?? null;
  const pushed = !("tab" in route);
  const category = "buy" in route ? categories?.find(c => c.id === route.buy) : undefined;

  return (
    <div className="app" data-pushed={pushed}>
      {!pushed && (
        <header className="top">
          <a className="wordmark" href="#/" aria-label="Karto" onClick={e => { e.preventDefault(); tab("home"); }}><Logo /></a>
          <label className="country">
            <span className="country-flag" aria-hidden>{flag(country)}</span>
            <span className="country-code">{info.name}</span>
            <select value={country} aria-label="Country" onChange={e => { setAgain(null); setCountry(e.target.value); }}>
              {(countries.length ? countries : [info]).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <CaretDown size={14} aria-hidden />
          </label>
          <HeaderLinks tab={"tab" in route ? route.tab : null} onTab={tab} />
        </header>
      )}

      {error && <p className="notice" role="alert">{error}</p>}

      <AnimatePresence mode="popLayout" initial={false}>
        <motion.main key={routeKey(route)}
          initial={pushed ? { opacity: 0, x: 28 } : { opacity: 0 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}
          transition={{ type: "spring", stiffness: 520, damping: 44, opacity: { duration: 0.16 } }}>
          {"order" in route ? (
            <>
              <AppBar onBack={back} />
              <OrderView key={route.order} id={route.order} snapshot={snapshot} onAgain={sendAgain} />
            </>
          ) : "buy" in route ? (
            <>
              <AppBar title={category ? shortCategory(category) : undefined} onBack={back} />
              <TopUp key={`${country}-${route.buy}-${again?.productId ?? ""}-${again?.billersCode ?? ""}`} country={info} category={route.buy}
                mode={health?.providerMode ?? null} onPay={setPick} again={again?.category === route.buy ? again : null} />
            </>
          ) : route.tab === "orders" ? (
            <OrdersPage onOpen={id => open(id)} />
          ) : route.tab === "wallet" ? (
            <WalletPage health={health} />
          ) : (
            <Home categories={categories} heldNow={heldNow} recent={recent} onCategory={buy} onOpen={id => open(id)} onAgain={sendAgain} />
          )}
        </motion.main>
      </AnimatePresence>

      {!pushed && <TabBar tab={route.tab} onTab={tab} />}
      <PaySheet pick={pick} health={health} onClose={() => setPick(null)} onPaid={open} />
      <HeadsUpHost />
    </div>
  );
}

function announce(o: Order, onOpen: () => void) {
  const what = `${orderWhat(o)} · ${o.productName}`;
  if (o.state === "SETTLED") {
    headsUp({ tone: "done", icon: <DrawnCheck size={24} />, title: `${what} delivered`,
      detail: `${prettyAccount(o.billersCode)} · ${ckbText(ckb(o.assetAmount))} paid over Fiber`, onOpen });
  } else {
    headsUp({ tone: "fail", icon: <ArrowUUpLeft size={20} aria-hidden />, title: o.state === "EXPIRED" ? "Invoice expired unpaid" : `${what} not delivered`,
      detail: "Karto didn't collect it. Nothing was charged.", onOpen });
  }
}
