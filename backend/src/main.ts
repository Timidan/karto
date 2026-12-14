import { existsSync } from "node:fs";
import { buildApp } from "./app.ts";
import { config } from "./config.ts";

process.umask(0o077);
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const cfg = config();
const { app } = buildApp(cfg);
const address = await app.listen({ host: process.env.HOST || "127.0.0.1", port: cfg.port });
console.log(`Karto API listening on ${address}`);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { void app.close(); });
}
