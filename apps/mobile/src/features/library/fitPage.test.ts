import { fitPage, limitPan, zoomOffset } from './fitPage';

describe('fitPage', () => {
  it('fills the width with a portrait page on a tall frame', () => {
    expect(fitPage({ width: 358, height: 700 }, 1275 / 1650, 12)).toEqual({ width: 334, height: 334 / (1275 / 1650) });
  });

  it('fills the height with a landscape page on a short frame', () => {
    const page = fitPage({ width: 800, height: 300 }, 2, 10);
    expect(page).toEqual({ width: 560, height: 280 });
  });

  it('gives nothing until the frame and page have a size', () => {
    expect(fitPage({ width: 0, height: 0 }, 0.77, 12)).toBeNull();
    expect(fitPage({ width: 358, height: 700 }, 0, 12)).toBeNull();
  });
});

describe('reading a sheet inside the viewer', () => {
  it('never lets a drag expose blank space when the page fills the viewport', () => {
    expect(limitPan(500, 200, 320, 2)).toBe(40);
    expect(limitPan(-121, 200, 320, 2)).toBe(-40);
    expect(limitPan(26, 200, 320, 1.5)).toBe(0);
  });

  it('keeps the text under the finger as it moves during a pinch', () => {
    // The line is 40 units above centre on the sheet and is already magnified.
    const line = -40;
    const previous = line * 2 + 10;
    const target = previous + 25;
    const offset = zoomOffset(10, 2, 3, previous, target);
    expect(line * 3 + offset).toBe(target);
  });

  it('holds the top of a page in place when the technician taps zoom in', () => {
    const top = -100;
    const offset = zoomOffset(0, 1, 2.5, top, top);
    expect(top * 2.5 + offset).toBe(top);
  });
});
