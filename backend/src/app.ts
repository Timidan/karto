import Fastify from "fastify";
import type {
  CatalogQuery, CatalogResponse, CountriesResponse, OptionsQuery, OptionsResponse, VerifyRequest, VerifyResponse, CreateOrderRequest, CreateOrderResponse, HealthResponse,
  OrderDetail, PayDemoRequest, WalletResponse,
} from "../../shared/contract.ts";
import { config } from "./config.ts";
import { byNode, rpcClient } from "./fiber/rpc-client.ts";
import { simClient } from "./fiber/sim-client.ts";
import { engine } from "./orders/engine.ts";
import { openStore, RequestError } from "./orders/store.ts";
import { vtpass } from "./providers/vtpass.ts";
import { checkQuery, NAIRA_PER_QUOTE } from "./providers/provider.ts";
import { simProvider } from "./providers/sim.ts";

type SingleOrder = { Params: { id: string }; Reply: OrderDetail };
export function buildApp(cfg = config()) {
  const app = Fastify({
    bodyLimit: 4096,
    trustProxy: ["loopback", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
  });
  const store = openStore(cfg);
  const fiber = cfg.live ? rpcClient() : simClient(store.db, cfg);
  const provider = cfg.vtpass ? vtpass(cfg.vtpass, cfg.quoteUnits) : simProvider(store.db, cfg.quoteUnits);
  const orders = engine(cfg, store, fiber, provider);
  const fiberMode = cfg.live ? "fiber_live" : "fiber_sim";
  const providerMode = cfg.vtpass ? "vtpass_sandbox" : "provider_sim";
  const wallet = async (): Promise<WalletResponse> => ({
    asset: cfg.asset, channels: await byNode(cfg.router, role => fiber.listChannels(role)),
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof RequestError) return reply.code(error.statusCode).send({ error: error.message });
    if (error instanceof Error && "statusCode" in error && Number(error.statusCode) < 500) {
      return reply.code(Number(error.statusCode)).send({ error: "Invalid request" });
    }
    return reply.code(502).send({ error: "Karto could not confirm the operation. Check order history before retrying." });
  });
  app.addHook("onSend", async (_req, reply) => { reply.header("Cache-Control", "no-store"); });

  app.get<{ Reply: HealthResponse }>("/api/health", async () => ({
    fiberMode, providerMode, nodes: await byNode(cfg.router, role => fiber.nodeInfo(role)), ...await wallet(),
  }));
  app.get<{ Reply: CountriesResponse }>("/api/countries", async () => ({ countries: await provider.countries() }));
  app.get<{ Querystring: CatalogQuery; Reply: CatalogResponse }>("/api/catalog", async req => {
    const query = { ...req.query, country: req.query.country ?? "NG" };
    checkQuery(query);
    return { country: query.country, providerMode, asset: cfg.asset, unitsPerNaira: cfg.quoteUnits / NAIRA_PER_QUOTE,
      ...await provider.catalog(query) };
  });
  app.get<{ Querystring: OptionsQuery; Reply: OptionsResponse }>("/api/options", async req => ({
    options: await provider.options(req.query),
  }));
  app.post<{ Body: VerifyRequest; Reply: VerifyResponse }>("/api/verify", async req => {
    checkQuery(req.body, true);
    try {
      const { product } = await provider.catalog(req.body);
      if (!product?.verify) throw new RequestError(400, "This product does not support verification");
      return await provider.verify(product, req.body);
    } catch (error) {
      if (error instanceof RequestError && error.statusCode < 500) throw error;
      throw new RequestError(502, "Couldn't check this account right now. Try again.");
    }
  });
  app.get<{ Reply: WalletResponse }>("/api/wallet", wallet);
  app.post<{ Body: CreateOrderRequest; Reply: CreateOrderResponse }>("/api/orders", async (req, reply) => {
    const result = await orders.create(req.body);
    return reply.code(201).send(result);
  });
  app.post<SingleOrder & { Body: PayDemoRequest }>("/api/orders/:id/pay-demo", async (req, reply) => {
    const body = req.body === undefined ? {} : req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => k !== "faultMode")) {
      throw new RequestError(400, "Invalid pay-demo request");
    }
    const { faultMode: fault = "none" } = body;
    if (!["none", "provider_reject", "ambiguous_timeout"].includes(fault)) {
      throw new RequestError(400, "Unknown faultMode");
    }
    const remaining = await orders.pay(req.params.id, fault, req.ip);
    reply.header("X-RateLimit-Remaining", remaining);
    return orders.detail(req.params.id);
  });
  app.get<SingleOrder>("/api/orders/:id", req => orders.detail(req.params.id));
  app.post<SingleOrder>("/api/orders/:id/reconcile", async req => {
    await orders.reconcile(req.params.id);
    return orders.detail(req.params.id);
  });

  let timer: NodeJS.Timeout;
  app.addHook("onReady", async () => {
    await orders.recover();
    timer = setInterval(() => { void orders.recover(); }, cfg.interval);
    timer.unref();
  });
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await orders.close();
    store.db.close();
  });
  return { app, fiber, provider };
}
