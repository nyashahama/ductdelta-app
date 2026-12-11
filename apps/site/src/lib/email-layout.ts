// Shared layout for DuctDelta emails. Table-based with inline styles so it renders the same in
// Gmail, Outlook and Apple Mail; the single <style> block only adds optional mobile tweaks.
// Callers pass `body` as trusted HTML and every other field as plain text.

export const EMAIL_COLORS = {
  paper: "#f1f3f7",
  white: "#ffffff",
  ink: "#0f1012",
  ink2: "#33363d",
  mute: "#5a5f6a",
  line: "#d9dde6",
  signal: "#e8401c",
} as const;

export const EMAIL_FONT = "'Geist',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const EMAIL_MONO = "'DM Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface EmailLayout {
  title: string;
  preheader: string;
  eyebrow: string;
  heading: string;
  body: string;
  footer: string;
}

export function renderEmailLayout(layout: EmailLayout): string {
  const c = EMAIL_COLORS;
  return (
    `<!DOCTYPE html>` +
    `<html lang="en"><head>` +
    `<meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light">` +
    `<meta name="supported-color-schemes" content="light">` +
    `<title>${escapeHtml(layout.title)}</title>` +
    `<style>@media (max-width:620px){.dd-card{border-radius:0!important}.dd-pad{padding-left:20px!important;padding-right:20px!important}}</style>` +
    `</head>` +
    `<body style="margin:0;padding:0;background:${c.paper};color:${c.ink};font-family:${EMAIL_FONT};-webkit-font-smoothing:antialiased">` +
    // Preview text shown next to the subject in the inbox list, hidden in the message itself.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(layout.preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${c.paper}">` +
    `<tr><td align="center" style="padding:32px 12px">` +
    `<table role="presentation" class="dd-card" width="600" cellpadding="0" cellspacing="0" border="0" ` +
    `style="width:100%;max-width:600px;background:${c.white};border:1px solid ${c.line};border-radius:14px;overflow:hidden">` +
    // Header: gauge-orange dot and wordmark on ink.
    `<tr><td class="dd-pad" style="background:${c.ink};padding:20px 32px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td style="vertical-align:middle;font-size:0;line-height:0"><div style="width:12px;height:12px;background:${c.signal};border-radius:6px"></div></td>` +
    `<td style="padding-left:10px;color:${c.white};font-size:18px;font-weight:600;letter-spacing:-0.03em">DuctDelta</td>` +
    `</tr></table></td></tr>` +
    `<tr><td class="dd-pad" style="padding:32px 32px 8px">` +
    `<p style="margin:0 0 8px;font-family:${EMAIL_MONO};font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:${c.signal}">${escapeHtml(layout.eyebrow)}</p>` +
    `<h1 style="margin:0;font-size:24px;line-height:1.25;font-weight:600;letter-spacing:-0.02em;color:${c.ink}">${escapeHtml(layout.heading)}</h1>` +
    `</td></tr>` +
    `<tr><td class="dd-pad" style="padding:8px 32px 32px;font-size:15px;line-height:1.55;color:${c.ink2}">${layout.body}</td></tr>` +
    `<tr><td class="dd-pad" style="padding:20px 32px;border-top:1px solid ${c.line};font-size:12px;line-height:1.5;color:${c.mute}">${escapeHtml(layout.footer)}</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}
