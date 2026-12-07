// Pilot request handling: validation, the notification email and delivery through Resend.
// Pure apart from sendPilotEmail, which takes its fetch so tests can replace it.
import { EMAIL_COLORS, EMAIL_MONO, escapeHtml, renderEmailLayout } from "./email-layout.ts";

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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatUtc(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC`;
}

// A dialable number for tel: links, or undefined when the field holds too few digits to call.
function telNumber(phone: string): string | undefined {
  const digits = phone.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  return digits.replace(/\D/g, "").length >= 6 ? digits : undefined;
}

function button(href: string, label: string, primary: boolean): string {
  const c = EMAIL_COLORS;
  const style = primary
    ? `background:${c.signal};color:${c.white};border:1px solid ${c.signal}`
    : `background:${c.white};color:${c.ink};border:1px solid ${c.line}`;
  return (
    `<td style="padding:0 8px 8px 0"><a href="${escapeHtml(href)}" ` +
    `style="display:inline-block;padding:11px 18px;border-radius:8px;font-size:14px;font-weight:600;text-decoration:none;${style}">` +
    `${escapeHtml(label)}</a></td>`
  );
}

export function buildPilotEmail(
  request: PilotRequest,
  route: { from: string; to: string },
  options: { receivedAt?: Date } = {},
): ResendEmail {
  const c = EMAIL_COLORS;
  const received = formatUtc(options.receivedAt ?? new Date());
  const firstName = request.name.split(/\s+/)[0] || request.name;
  const summary = `${request.company} · ${request.technicians} technicians`;
  const replyHref = `mailto:${encodeURIComponent(request.email)}?subject=${encodeURIComponent("Re: Your DuctDelta pilot request")}`;
  const tel = telNumber(request.phone);

  const rows: [string, string][] = [
    ["Name", request.name],
    ["Company", request.company],
    ["Work email", request.email],
    ["Phone", request.phone || "Not given"],
    ["Technicians", request.technicians],
  ];
  const subject = `Pilot request: ${request.company} (${request.technicians} techs)`.replace(/[\r\n]+/g, " ");
  const text =
    `New DuctDelta pilot request\n` +
    `Received ${received}\n\n` +
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\nMessage:\n${request.message || "None"}\n\n` +
    `Reply to this email to answer ${request.name} directly.\n`;

  const detailRows = rows
    .map(
      ([k, v], i) =>
        `<tr><td style="padding:10px 0;width:120px;vertical-align:top;font-size:13px;line-height:22px;color:${c.mute};${i ? `border-top:1px solid ${c.line}` : ""}">${k}</td>` +
        `<td style="padding:10px 0;vertical-align:top;font-size:15px;line-height:22px;color:${c.ink};${i ? `border-top:1px solid ${c.line}` : ""}">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  const message = request.message
    ? escapeHtml(request.message).replace(/\r?\n/g, "<br>")
    : `<span style="color:${c.mute}">No message</span>`;

  const body =
    `<p style="margin:0 0 20px;font-size:16px;color:${c.ink2}">${escapeHtml(summary)}</p>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px"><tr>` +
    button(replyHref, `Reply to ${firstName}`, true) +
    (tel ? button(`tel:${tel}`, `Call ${request.phone}`, false) : "") +
    `</tr></table>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">${detailRows}</table>` +
    `<p style="margin:0 0 8px;font-family:${EMAIL_MONO};font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:${c.mute}">Message</p>` +
    `<div style="padding:16px 18px;background:${c.paper};border-left:3px solid ${c.signal};border-radius:4px;font-size:15px;line-height:1.6;color:${c.ink}">${message}</div>` +
    `<p style="margin:24px 0 0;font-size:14px;color:${c.mute}">Reply to this email to answer ${escapeHtml(request.name)} directly.</p>`;

  const html = renderEmailLayout({
    title: subject,
    preheader: `${summary}. ${request.message ? request.message.slice(0, 90) : "No message"}`,
    eyebrow: "New pilot request",
    heading: `${request.name} asked for a pilot`,
    body,
    footer: `Received ${received} from the pilot form on ductdelta.com.`,
  });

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
