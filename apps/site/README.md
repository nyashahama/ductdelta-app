# Marketing site

Astro static site for ductdelta.com. One page today (`src/pages/index.astro`), built from
section components in `src/components`. Design tokens live in `src/styles/global.css`.

- Run: `just site` (http://127.0.0.1:4321)
- Verify: `just site-check` (frozen install and a full static build). CI runs the same plus `pnpm audit`.

Content rules: no invented customer names, logos, testimonials or statistics. Metrics show
`[PILOT]` until pilot results exist. Equipment model and part numbers are fictional.
`Cta.astro` has a placeholder `PILOT_URL` until the booking link exists.
