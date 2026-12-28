// Test the production HTTP handler, including routing and rendered text without JS.
import assert from "node:assert/strict";
import { once } from "node:events";

const canonical = "https://ductdelta.com/privacy";
const live = process.argv.includes("--public");
let server;
let url = canonical;
try {
  if (!live) {
    process.env.HOST = "127.0.0.1";
    process.env.PORT = "0";
    ({ server } = await import("../server.mjs"));
    if (!server.listening) await once(server, "listening");
    url = `http://127.0.0.1:${server.address().port}/privacy`;
  }
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, `${url} returned HTTP ${response.status}`);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.ok(html.includes(`rel="canonical" href="${canonical}"`), "Missing privacy canonical");
  assert.match(html, /<h1\b[^>]*>Privacy notice<\/h1>/);
  assert.ok(html.includes('href="#site-links"') && html.includes('id="site-links"'), "Missing static navigation");
  for (const label of ["On your phone", "camera", "microphone", "offline", "Signing out", "Your choices", "delete"]) {
    assert.ok(html.includes(label), `Missing privacy disclosure: ${label}`);
  }
  console.log(`Verified ${url} including mobile disclosures and deletion requests`);
} finally {
  server?.close();
}
