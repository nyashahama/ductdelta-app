// Pilot request handling: validation, the notification email and delivery through Resend.
// Pure apart from sendPilotEmail, which takes its fetch so tests can replace it.

export const TECHNICIAN_BANDS = ["1-5", "6-15", "16-50", "51+"] as const;
export type TechnicianBand = (typeof TECHNICIAN_BANDS)[number];

export interface PilotRequest {
  name: string;
  company: string;
  email: string;
  phone: string;
  technicians: TechnicianBand;
  message: string;
}

export type PilotField = keyof PilotRequest;

export type ParseResult =
  | { kind: "ok"; request: PilotRequest }
  | { kind: "invalid"; errors: Partial<Record<PilotField, string>>; values: Record<string, string> }
  | { kind: "spam" };

type FormLike = Record<string, unknown> | FormData;

const LIMITS: Record<PilotField, number> = {
  name: 100,
  company: 150,
  email: 254,
  phone: 40,
  technicians: 10,
  message: 2000,
};

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

function field(form: FormLike, key: string): string {
  const raw = form instanceof FormData ? form.get(key) : form[key];
  return typeof raw === "string" ? raw.trim() : "";
}

export function parsePilotForm(form: FormLike): ParseResult {
  if (field(form, "website") !== "") return { kind: "spam" };

  const values = {
    name: field(form, "name"),
    company: field(form, "company"),
    email: field(form, "email"),
    phone: field(form, "phone"),
    technicians: field(form, "technicians"),
    message: field(form, "message"),
  };
  const errors: Partial<Record<PilotField, string>> = {};

  if (!values.name) errors.name = "Enter your name.";
  if (!values.company) errors.company = "Enter your company name.";
  if (!EMAIL.test(values.email)) errors.email = "Enter a valid work email.";
  if (!(TECHNICIAN_BANDS as readonly string[]).includes(values.technicians)) {
    errors.technicians = "Choose how many technicians you have.";
  }
  for (const key of Object.keys(LIMITS) as PilotField[]) {
    if (!errors[key] && values[key].length > LIMITS[key]) {
      errors[key] = `Keep this under ${LIMITS[key]} characters.`;
    }
  }

  if (Object.keys(errors).length > 0) return { kind: "invalid", errors, values };
  return { kind: "ok", request: { ...values, technicians: values.technicians as TechnicianBand } };
}

export interface ResendEmail {
  from: string;
  to: string[];
  reply_to: string;
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildPilotEmail(request: PilotRequest, route: { from: string; to: string }): ResendEmail {
  const rows: [string, string][] = [
    ["Name", request.name],
    ["Company", request.company],
    ["Email", request.email],
    ["Phone", request.phone || "Not given"],
    ["Technicians", request.technicians],
    ["Message", request.message || "None"],
  ];
  const subject = `Pilot request: ${request.company} (${request.technicians} techs)`.replace(/[\r\n]+/g, " ");
  const text = `New DuctDelta pilot request\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n`;
  const html =
    `<div style="font-family:system-ui,sans-serif;color:#0f1012">` +
    `<h2 style="font-weight:500">New DuctDelta pilot request</h2>` +
    `<table cellpadding="6" style="border-collapse:collapse">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="color:#5a5f6a;vertical-align:top">${k}</td>` +
          `<td style="white-space:pre-wrap">${escapeHtml(v)}</td></tr>`,
      )
      .join("") +
    `</table><p style="color:#5a5f6a">Reply to this email to answer ${escapeHtml(request.name)} directly.</p></div>`;

  return { from: route.from, to: [route.to], reply_to: request.email, subject, text, html };
}

export interface MailConfig {
  apiKey: string;
  from: string;
  inbox: string;
  apiUrl: string;
}

// Same variables the v1 server used for Resend; DUCTDELTA_EMAIL_REPLY_TO is the monitored support inbox.
export function loadMailConfig(
  env: Record<string, string | undefined>,
): { kind: "ok"; config: MailConfig } | { kind: "missing"; missing: string[] } {
  const required = ["DUCTDELTA_RESEND_API_KEY", "DUCTDELTA_RESEND_FROM", "DUCTDELTA_EMAIL_REPLY_TO"];
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length > 0) return { kind: "missing", missing };
  return {
    kind: "ok",
    config: {
      apiKey: env.DUCTDELTA_RESEND_API_KEY!.trim(),
      from: env.DUCTDELTA_RESEND_FROM!.trim(),
      inbox: env.DUCTDELTA_EMAIL_REPLY_TO!.trim(),
      apiUrl: (env.DUCTDELTA_RESEND_API_URL?.trim() || "https://api.resend.com").replace(/\/+$/, ""),
    },
  };
}

export async function sendPilotEmail(
  email: ResendEmail,
  options: { apiKey: string; apiUrl: string; idempotencyKey: string; fetch?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  const doFetch = options.fetch ?? fetch;
  const response = await doFetch(`${options.apiUrl}/emails`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": options.idempotencyKey,
    },
    body: JSON.stringify(email),
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  });
  if (!response.ok) {
    throw new Error(`Resend refused the pilot email: HTTP ${response.status}`);
  }
}

export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number }) {
  const now = options.now ?? Date.now;
  const hits = new Map<string, number[]>();
  return {
    allow(key: string): boolean {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((at) => t - at < options.windowMs);
      if (recent.length >= options.limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        for (const [k, times] of hits) if (times.every((at) => t - at >= options.windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}

// One limiter per server process: five requests per connection every ten minutes.
export const pilotLimiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 });
