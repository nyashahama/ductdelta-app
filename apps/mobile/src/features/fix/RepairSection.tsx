import { useRef, type ComponentProps, type ReactNode } from 'react';
import { View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { color, Icon, ListRow, type Screen, space } from '@/ui';

export type Reveal = (top: number, height: number, adding: boolean) => void;

/** Only move the form if part of the section would be behind the footer. */
export function useRepairScroll() {
  const ref = useRef<ScrollViewInstance>(null);
  const height = useRef(0);
  const offset = useRef(0);
  const reduced = useReducedMotion();
  const scrollProps: ComponentProps<typeof Screen>['scrollProps'] = {
    ref,
    onLayout: ({ nativeEvent }) => { height.current = nativeEvent.layout.height; },
    onScroll: ({ nativeEvent }) => { offset.current = nativeEvent.contentOffset.y; },
    scrollEventThrottle: 1,
  };
  const reveal: Reveal = (top, size, adding) => {
    const bottom = top + size + space.lg;
    if (!height.current || bottom <= offset.current + height.current) return;
    // Opening a long list shows the first entry. Adding to it shows the last.
    const y = adding ? bottom - height.current : Math.min(top - space.lg, bottom - height.current);
    if (y > offset.current) ref.current?.scrollTo({ y, animated: !reduced });
  };
  return { scrollProps, reveal };
}

type Props = Pick<ComponentProps<typeof ListRow>, 'title' | 'subtitle' | 'icon'> & {
  expanded: boolean;
  entries?: number;
  toggle: () => void;
  reveal: Reveal;
  children: ReactNode;
};

export function RepairSection({ expanded, entries = 0, toggle, reveal, children, subtitle, ...label }: Props) {
  const count = useRef(entries);
  const opening = useRef(false);
  return (
    <View style={{ gap: space.lg }} onLayout={({ nativeEvent: { layout } }) => {
      const adding = entries > count.current;
      count.current = entries;
      if (!expanded || (!opening.current && !adding)) return;
      opening.current = false;
      reveal(layout.y, layout.height, adding);
    }}>
      <ListRow {...label} subtitle={expanded ? null : subtitle} expanded={expanded} onPress={() => {
        opening.current = !expanded;
        toggle();
      }} trailing={<Icon name={expanded ? 'chevron-up' : 'chevron-right'} size={20} tint={color.text.secondary} />} />
      {expanded ? children : null}
    </View>
  );
}
