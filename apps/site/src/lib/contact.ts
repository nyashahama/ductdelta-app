// The public contact address is the monitored support inbox that v1 already configures
// for email replies (DUCTDELTA_EMAIL_REPLY_TO). Read at request time, never baked into the build.
export function contactEmail(env: Record<string, string | undefined> = process.env): string | undefined {
  const value = env.DUCTDELTA_EMAIL_REPLY_TO?.trim();
  return value && /^[^\s@]+@[^\s@]+$/.test(value) ? value : undefined;
}
