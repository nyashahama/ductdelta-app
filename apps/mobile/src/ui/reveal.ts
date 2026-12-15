import type { ScrollViewInstance, ViewInstance } from 'react-native';

import { space } from './tokens';

/** Move only as far as necessary. Keep the start of a tall entry in reach. */
export function revealInForm(scroll: ScrollViewInstance | null, target: ViewInstance | null, animated: boolean, field?: ViewInstance['parentElement']) {
  if (!scroll || !target) return;
  const viewport = scroll.getBoundingClientRect();
  const group = field?.contains(target) ? field.getBoundingClientRect() : null;
  const box = group?.height && group.height <= viewport.height ? group : target.getBoundingClientRect();
  if (!viewport.height || !box.height) return;
  const spaceAround = Math.min(space.lg, Math.max(0, (viewport.height - box.height) / 2));
  const start = box.top - viewport.top - spaceAround;
  const end = box.bottom - viewport.bottom + spaceAround;
  const delta = Math.min(start, Math.max(0, end));
  if (Math.abs(delta) > 1) scroll.scrollTo({ y: Math.max(0, scroll.scrollTop + delta), animated });
}
