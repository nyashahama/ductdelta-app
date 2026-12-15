import { color, contrast, palette } from './tokens';

describe('sunlight contrast', () => {
  const textPairs: [string, string, string][] = [
    ['primary text on canvas', color.text.primary, color.bg.canvas],
    ['primary text on surface', color.text.primary, color.bg.surface],
    ['secondary text on canvas', color.text.secondary, color.bg.canvas],
    ['secondary text on surface', color.text.secondary, color.bg.surface],
    ['muted text on canvas', color.text.muted, color.bg.canvas],
    ['muted text on sunken', color.text.muted, color.bg.sunken],
    ['primary action label', color.action.onPrimary, color.action.primary],
    ['secondary action label', color.action.onSecondary, color.action.secondaryBg],
    ['link on canvas', color.text.link, color.bg.canvas],
    ['safety note', color.safety.text, color.safety.bg],
    ['danger note', color.danger.text, color.danger.bg],
    ['danger button label', palette.white, color.danger.solid],
    ['unverified chip', color.unverified.text, color.unverified.bg],
    ['verified chip', color.verified.text, color.verified.bg],
    ['info note', color.info.text, color.info.bg],
    ['offline banner', color.offline.text, color.offline.bg],
  ];

  it.each(textPairs)('%s is at least 7:1', (_name, fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(7);
  });

  it('keeps captions readable over the brightest part of a photo', () => {
    const shade = color.photoShade;
    const opacity = parseInt(shade.slice(7), 16) / 255;
    const channels = [1, 3, 5].map(i => {
      const ink = parseInt(shade.slice(i, i + 2), 16);
      return Math.round(ink * opacity + 255 * (1 - opacity)).toString(16).padStart(2, '0');
    });
    expect(contrast(color.text.inverse, '#' + channels.join(''))).toBeGreaterThanOrEqual(7);
  });

  it('control borders are at least 3:1 against the canvas (WCAG 1.4.11)', () => {
    expect(contrast(color.border.strong, color.bg.canvas)).toBeGreaterThanOrEqual(3);
    expect(contrast(color.safety.border, color.safety.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(color.unverified.border, color.bg.canvas)).toBeGreaterThanOrEqual(3);
  });
});
