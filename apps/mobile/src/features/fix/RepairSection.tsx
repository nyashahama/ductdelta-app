import { useCallback, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { View, type ScrollViewInstance, type ViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { color, Icon, ListRow, space } from '@/ui';

export type Reveal = (target: ViewInstance | null) => void;

/** Reveal the whole entry if it fits. Otherwise prioritise its first field. */
export function useRepairScroll() {
  const ref = useRef<ScrollViewInstance>(null);
  const reduced = useReducedMotion();
  const reveal = useCallback<Reveal>(target => {
    const scroll = ref.current;
    if (!scroll || !target) return;
    const viewport = scroll.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    if (!viewport.height || !box.height) return;
    const spaceAround = Math.min(space.lg, Math.max(0, (viewport.height - box.height) / 2));
    const start = box.top - viewport.top - spaceAround;
    const end = box.bottom - viewport.bottom + spaceAround;
    const delta = Math.min(start, Math.max(0, end));
    if (Math.abs(delta) > 1) scroll.scrollTo({ y: Math.max(0, scroll.scrollTop + delta), animated: !reduced });
  }, [reduced]);
  return { scrollProps: { ref }, reveal };
}

/** Only reveal a new row, never scroll in response to editing one. */
export function useNewEntry(count: number, reveal: Reveal) {
  const last = useRef<ViewInstance>(null);
  const previous = useRef(count);
  useLayoutEffect(() => {
    if (count > previous.current) reveal(last.current);
    previous.current = count;
  }, [count, reveal]);
  return last;
}

type Props = Pick<ComponentProps<typeof ListRow>, 'title' | 'subtitle' | 'icon'> & {
  expanded: boolean;
  toggle: () => void;
  reveal: Reveal;
  children: ReactNode;
};

export function RepairSection({ expanded, toggle, reveal, children, subtitle, ...label }: Props) {
  const section = useRef<ViewInstance>(null);
  const opening = useRef(false);
  useLayoutEffect(() => {
    if (expanded && opening.current) reveal(section.current);
    opening.current = false;
  }, [expanded, reveal]);

  return (
    <View ref={section} style={{ gap: space.lg }}>
      <ListRow {...label} subtitle={expanded ? null : subtitle} expanded={expanded} onPress={() => {
        opening.current = !expanded;
        toggle();
      }} trailing={<Icon name={expanded ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />} />
      {expanded ? children : null}
    </View>
  );
}
