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
    // Trust only the public site, its Fly hostname and local development.
    allowedDomains: [
      { hostname: "ductdelta.com", protocol: "https" },
      { hostname: "www.ductdelta.com", protocol: "https" },
      { hostname: "ductdelta-site.fly.dev", protocol: "https" },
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
