import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml, renderEmailLayout } from "./email-layout.ts";

test("wraps content in a branded, email-safe document", () => {
  const html = renderEmailLayout({
    title: "Hello & welcome",
    preheader: "Short <preview>",
    eyebrow: "Notice",
    heading: "A heading",
    body: "<p>Body</p>",
    footer: "Sent by <DuctDelta>",
  });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.ok(html.includes("<title>Hello &amp; welcome</title>"));
  assert.ok(html.includes("Short &lt;preview&gt;"));
  assert.ok(html.includes("<p>Body</p>"));
  assert.ok(html.includes("Sent by &lt;DuctDelta&gt;"));
  assert.ok(html.includes('role="presentation"'));
  assert.ok(!/<(script|style|link)\b/i.test(html.replace(/<style>[^<]*<\/style>/, "")));
});

test("escapes every HTML-significant character", () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
});
