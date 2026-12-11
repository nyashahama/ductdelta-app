import node from "@astrojs/node";
import { defineConfig } from "astro/config";

// Production origin from v1 (docs/capture.md): https://ductdelta.com
export default defineConfig({
  site: "https://ductdelta.com",
  trailingSlash: "never",
  adapter: node({ mode: "standalone" }),
  devToolbar: { enabled: false },
  server: { host: "127.0.0.1", port: 4321 },
  security: {
    checkOrigin: true,
    // Hosts whose Host / X-Forwarded-* headers are trusted. Production and the Railway staging
    // domains (docs/capture.md on main), plus loopback for local runs.
    allowedDomains: [
      { hostname: "ductdelta.com", protocol: "https" },
      { hostname: "www.ductdelta.com", protocol: "https" },
      { hostname: "*.up.railway.app", protocol: "https" },
      { hostname: "localhost" },
      { hostname: "127.0.0.1" },
    ],
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'self'",
        "object-src 'none'",
      ],
    },
  },
});
