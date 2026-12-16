import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPilotEmail,
  createRateLimiter,
  loadMailConfig,
  parsePilotForm,
  sendPilotEmail,
} from "./pilot.ts";

const valid = {
  name: "Sam Rivera",
  company: "Northgate Mechanical",
  email: "sam@northgate.example",
  phone: "",
  technicians: "6-15",
  message: "Mostly rooftop units.",
  website: "",
};

test("accepts a complete request and trims fields", () => {
  const result = parsePilotForm({ ...valid, name: "  Sam Rivera  " });
  assert.equal(result.kind, "ok");
  if (result.kind === "ok") {
    assert.equal(result.request.name, "Sam Rivera");
    assert.equal(result.request.technicians, "6-15");
  }
});

test("reports each missing or invalid field", () => {
  const result = parsePilotForm({ ...valid, name: "", email: "not-an-email", technicians: "lots" });
  assert.equal(result.kind, "invalid");
  if (result.kind === "invalid") {
    assert.deepEqual(Object.keys(result.errors).sort(), ["email", "name", "technicians"]);
  }
});

test("rejects over-long fields", () => {
  const result = parsePilotForm({ ...valid, message: "x".repeat(2001) });
  assert.equal(result.kind, "invalid");
});

test("treats a filled honeypot as spam", () => {
  assert.equal(parsePilotForm({ ...valid, website: "http://spam.example" }).kind, "spam");
});

test("builds an email to the inbox that replies to the requester and escapes HTML", () => {
  const parsed = parsePilotForm({ ...valid, company: "<b>Acme</b> & Sons" });
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  const email = buildPilotEmail(parsed.request, { from: "DuctDelta <pilot@notify.example>", to: "support@example.test" });
  assert.deepEqual(email.to, ["support@example.test"]);
  assert.equal(email.reply_to, "sam@northgate.example");
  assert.match(email.subject, /Pilot request/);
  assert.ok(email.html.includes("&lt;b&gt;Acme&lt;/b&gt; &amp; Sons"));
  assert.ok(!email.html.includes("<b>Acme</b>"));
  assert.ok(email.text.includes("<b>Acme</b> & Sons"));
});

test("lays out the request with one-tap reply and call actions", () => {
  const parsed = parsePilotForm({ ...valid, phone: "+1 (555) 010-2030", message: "Line one\nLine <two>" });
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  const email = buildPilotEmail(
    parsed.request,
    { from: "a@example.test", to: "b@example.test" },
  );
  assert.match(email.html, /^<!DOCTYPE html>/);
  assert.ok(email.html.includes('href="mailto:sam%40northgate.example?subject=Re%3A%20Your%20DuctDelta%20pilot%20request"'));
  assert.ok(email.html.includes('href="tel:+15550102030"'));
  assert.ok(email.html.includes("Line one<br>Line &lt;two&gt;"));
  assert.ok(email.html.includes("Northgate Mechanical · 6-15 technicians"));
  assert.ok(email.html.includes("We aim to reply within one business day."));
  assert.ok(email.text.includes("We aim to reply within one business day."));
  assert.ok(email.text.includes("Reply to this email to answer Sam Rivera directly."));
});

test("leaves out the call action when no usable phone number was given", () => {
  const parsed = parsePilotForm({ ...valid, phone: "ask me" });
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  const email = buildPilotEmail(parsed.request, { from: "a@example.test", to: "b@example.test" });
  assert.ok(!email.html.includes("tel:"));
  assert.ok(email.html.includes("ask me"));
});

test("strips line breaks from the subject", () => {
  const parsed = parsePilotForm({ ...valid, company: "Acme\r\nBcc: x@example.test" });
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  const email = buildPilotEmail(parsed.request, { from: "a@example.test", to: "b@example.test" });
  assert.ok(!/[\r\n]/.test(email.subject));
});

test("loads mail settings and names the missing ones", () => {
  assert.deepEqual(loadMailConfig({}), {
    kind: "missing",
    missing: ["DUCTDELTA_RESEND_API_KEY", "DUCTDELTA_RESEND_FROM", "DUCTDELTA_EMAIL_REPLY_TO"],
  });
  const ok = loadMailConfig({
    DUCTDELTA_RESEND_API_KEY: "re_test",
    DUCTDELTA_RESEND_FROM: "DuctDelta <pilot@notify.example>",
    DUCTDELTA_EMAIL_REPLY_TO: "support@example.test",
  });
  assert.equal(ok.kind, "ok");
  if (ok.kind === "ok") assert.equal(ok.config.apiUrl, "https://api.resend.com");
});

test("sends through Resend with auth and an idempotency key", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
  };
  await sendPilotEmail(
    { from: "a@example.test", to: ["b@example.test"], reply_to: "c@example.test", subject: "s", text: "t", html: "h" },
    { apiKey: "re_test", apiUrl: "http://127.0.0.1:9", fetch: fakeFetch },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:9/emails");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("authorization"), "Bearer re_test");
  assert.match(headers.get("idempotency-key") ?? "", /^[0-9a-f]{64}$/);
});

test("raises when Resend refuses the message", async () => {
  const fakeFetch = async () => new Response("bad", { status: 422 });
  await assert.rejects(
    sendPilotEmail(
      { from: "a", to: ["b"], reply_to: "c", subject: "s", text: "t", html: "h" },
      { apiKey: "k", apiUrl: "http://x", fetch: fakeFetch },
    ),
    /422/,
  );
});

test("rate limiter allows a burst then blocks until the window passes", () => {
  let now = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => now });
  assert.equal(limiter.allow("ip"), true);
  assert.equal(limiter.allow("ip"), true);
  assert.equal(limiter.allow("ip"), false);
  assert.equal(limiter.allow("other"), true);
  now = 1001;
  assert.equal(limiter.allow("ip"), true);
});

test("a later retry preserves the exact mail and key while contact and crew corrections get new keys", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-08T09:30:00Z") });
  const send = async (changes: Partial<typeof valid> = {}) => {
    const parsed = parsePilotForm({ ...valid, ...changes });
    assert.equal(parsed.kind, "ok");
    const email = buildPilotEmail(parsed.request, { from: "a@example.test", to: "b@example.test" });
    let key = "";
    let body = "";
    await sendPilotEmail(email, {
      apiKey: "fixture",
      apiUrl: "http://127.0.0.1:9",
      fetch: async (_, init) => {
        key = new Headers(init?.headers).get("idempotency-key") ?? "";
        body = String(init?.body);
        return new Response('{"id":"ok"}');
      },
    });
    return { key, body };
  };
  const initial = await send();
  t.mock.timers.tick(65_000);
  const retry = await send();
  assert.ok(initial.body === retry.body, "the timestamp must not change a repeated request");
  assert.match(initial.key, /^[0-9a-f]{64}$/);
  assert.equal(retry.key, initial.key);
  for (const change of [{ phone: "555-0100" }, { name: "Sam Carter" }, { technicians: "16-50" }]) {
    assert.notEqual((await send(change)).key, initial.key);
  }
});
