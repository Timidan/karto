import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The API listens on 127.0.0.1:3100 (KARTO_API overrides it); in production the proxy sends /api there too.
const api = process.env.KARTO_API ?? "http://127.0.0.1:3100";
// xfwd passes each device's address on, so the API's per-device payment limit sees the phone, not the proxy.
const proxy = { "/api": { target: api, xfwd: true } };
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy },
  preview: { proxy },
});
