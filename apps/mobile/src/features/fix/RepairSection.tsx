import { useCallback, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { View, type ScrollViewInstance, type TextInputInstance, type ViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { color, Icon, ListRow, space } from '@/ui';
import { revealInForm } from '@/ui/reveal';
import { afterFormLayout, type Reveal } from '@/ui/useNewEntry';

/** Reveal the whole entry if it fits. Otherwise prioritise its first field. */
export function useRepairScroll() {
  const ref = useRef<ScrollViewInstance>(null);
  const reduced = useReducedMotion();
  const reveal = useCallback<Reveal>(target => {
    revealInForm(ref.current, target, !reduced);
  }, [reduced]);
  // Android scrolls the input into view on focus, then the keyboard can
  // resize the scroller again. Include its label and reason at both points.
  const input = useRef<TextInputInstance>(null);
  const field = useRef<ViewInstance>(null);
  const showFeedback = useCallback(() => {
    if (!input.current?.isFocused()) return false;
    reveal(field.current);
    return true;
  }, [reveal]);
  return {
    scrollProps: { ref, showFeedback },
    // The browser updates its focus and scroll position after onFocus.
    invalid: { ref: input, fieldRef: field, onFocus: () => requestAnimationFrame(showFeedback) },
    reveal,
  };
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
    const opened = expanded && opening.current;
    opening.current = false;
    if (opened) return afterFormLayout(() => reveal(section.current));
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
