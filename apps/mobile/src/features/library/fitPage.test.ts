import { fitPage } from './fitPage';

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
