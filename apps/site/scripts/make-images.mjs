// Regenerates public/og.jpg (1200x630) and public/apple-touch-icon.png from the hero photo.
// Run with `pnpm images` after changing the brand or hero photo.
import sharp from "sharp";

const W = 1200;
const H = 630;

const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="g" x1="0" x2="1">
      <stop offset="0" stop-color="#0F1012" stop-opacity="1"/>
      <stop offset="0.55" stop-color="#0F1012" stop-opacity="0.85"/>
      <stop offset="1" stop-color="#0F1012" stop-opacity="0.35"/>
    </linearGradient>
    <radialGradient id="r" cx="0.85" cy="0.1" r="0.7">
      <stop offset="0" stop-color="#E8401C" stop-opacity="0.35"/>
      <stop offset="1" stop-color="#E8401C" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <rect width="100%" height="100%" fill="url(#r)"/>
  <g transform="translate(72 72)">
    <g transform="translate(-6 -9) scale(1.3)">
      <path d="M5.6 23.5A11.5 11.5 0 1 1 26.4 23.5" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none"/>
      <path d="M16 19.5 23 11" stroke="#E8401C" stroke-width="3" stroke-linecap="round"/>
      <circle cx="16" cy="19.5" r="2.6" fill="#E8401C"/>
    </g>
    <text x="44" y="22" font-family="Helvetica, Arial, sans-serif" font-size="28" font-weight="700" fill="#fff" letter-spacing="-0.5">DuctDelta</text>
  </g>
  <text x="72" y="340" font-family="Helvetica, Arial, sans-serif" font-size="76" font-weight="600" fill="#fff" letter-spacing="-3">Fewer callbacks.</text>
  <text x="72" y="424" font-family="Helvetica, Arial, sans-serif" font-size="76" font-weight="600" fill="#9ea3ad" letter-spacing="-3">The right part, first time.</text>
  <rect x="72" y="492" width="8" height="8" fill="#E8401C"/>
  <text x="92" y="501" font-family="DejaVu Sans Mono, monospace" font-size="20" fill="#d5d8de">Field diagnosis for commercial HVAC/R technicians</text>
</svg>`;

await sharp("src/assets/photos/rooftop-condensers.jpg")
  .resize(W, H, { fit: "cover", position: "right" })
  .modulate({ brightness: 0.8, saturation: 0.7 })
  .composite([{ input: Buffer.from(overlay) }])
  .jpeg({ quality: 86, mozjpeg: true })
  .toFile("public/og.jpg");

const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 32 32" fill="none">
  <rect width="32" height="32" fill="#0F1012"/>
  <path d="M7.2 22.6A9.8 9.8 0 1 1 24.8 22.6" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M16 19 21.8 12.2" stroke="#E8401C" stroke-width="2.6" stroke-linecap="round"/>
  <circle cx="16" cy="19" r="2.2" fill="#E8401C"/>
</svg>`;
await sharp(Buffer.from(icon)).png().toFile("public/apple-touch-icon.png");
console.log("wrote public/og.jpg and public/apple-touch-icon.png");
