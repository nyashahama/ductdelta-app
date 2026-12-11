/** The largest page of this shape (width ÷ height) that fits the frame, inset by `margin`. */
export function fitPage(frame: { width: number; height: number }, ratio: number, margin: number): { width: number; height: number } | null {
  const width = Math.min(frame.width - margin * 2, (frame.height - margin * 2) * ratio);
  return width > 0 && ratio > 0 ? { width, height: width / ratio } : null;
}
