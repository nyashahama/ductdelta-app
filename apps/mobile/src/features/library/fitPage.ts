/** The largest page of this shape (width ÷ height) that fits the frame, inset by `margin`. */
export function fitPage(frame: { width: number; height: number }, ratio: number, margin: number): { width: number; height: number } | null {
  const width = Math.min(frame.width - margin * 2, (frame.height - margin * 2) * ratio);
  return width > 0 && ratio > 0 ? { width, height: width / ratio } : null;
}

/** Centre a short edge. On a long edge stop as soon as the paper reaches the frame. */
export function limitPan(offset: number, sheet: number, viewport: number, scale: number): number {
  'worklet';
  const limit = Math.max(0, (sheet * scale - viewport) / 2);
  return Math.min(limit, Math.max(-limit, offset));
}

/** Focus points are measured from the centre of the stationary viewport. */
export function zoomOffset(offset: number, from: number, to: number, oldFocus: number, focus: number): number {
  'worklet';
  return focus + (offset - oldFocus) * to / from;
}
