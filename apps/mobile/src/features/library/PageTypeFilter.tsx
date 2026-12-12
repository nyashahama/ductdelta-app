import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { pageKinds, type Page } from '@/api/schemas';
import { Chip, color, Icon, PressableScale, Sheet, space, Text } from '@/ui';

type Kind = Page['kind'];

export const pageTypeLabels: Record<Kind, string> = {
  fault_table: 'Fault codes',
  wiring: 'Wiring',
  parts: 'Parts',
  procedure: 'Service procedure',
  spec: 'Specifications',
  other: 'Other',
};

export function PageTypeFilter({ kind, onChange }: { kind: Kind | null; onChange: (value: Kind | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Chip label={kind ? pageTypeLabels[kind] : 'Page type'} icon="chevron-down" selected={!!kind}
        testID="page-type-filter" accessibilityHint="Filter search results by page type" onPress={() => setOpen(true)} />
      {open && (
        <Sheet visible title="Page type" onClose={() => setOpen(false)}>
          {[null, ...pageKinds].map(value => {
            const label = value ? pageTypeLabels[value] : 'All page types';
            return (
              <PressableScale key={value ?? 'all'} accessibilityRole="button" accessibilityLabel={label}
                accessibilityState={{ selected: kind === value }} style={styles.option}
                onPress={() => { setOpen(false); onChange(value); }}>
                <Text variant="bodyStrong" style={styles.name}>{label}</Text>
                {kind === value ? <Icon name="check" size={22} tint={color.action.primary} /> : null}
              </PressableScale>
            );
          })}
        </Sheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  option: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  name: { flex: 1 },
});
