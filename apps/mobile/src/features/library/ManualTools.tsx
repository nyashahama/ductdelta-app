import { useRef, useState } from 'react';
import { Keyboard, StyleSheet, View, type TextInputInstance } from 'react-native';

import { commonText, libraryText } from '@/messages';
import type { SavedPageSummary } from '@/offline/cache';
import { Button, Chip, color, Icon, IconButton, PressableScale, Sheet, space, Text, TextField } from '@/ui';
import { SearchField } from '@/ui/SearchField';

import { openPage } from './ReferenceRows';

type Manual = { id: string; title: string; pages: SavedPageSummary[] };

/** The cache returns pages in document and page order. Titles need not be unique. */
export function groupManuals(pages: SavedPageSummary[]): Manual[] {
  const manuals = new Map<string, Manual>();
  for (const page of pages) {
    let manual = manuals.get(page.document_id);
    if (!manual) {
      manual = { id: page.document_id, title: page.document_title, pages: [] };
      manuals.set(manual.id, manual);
    }
    manual.pages.push(page);
  }
  return Array.from(manuals.values());
}

export function ManualTools({ manuals, current, onChoose }: {
  manuals: Manual[];
  current: Manual;
  onChoose: (documentId: string) => void;
}) {
  const [tool, setTool] = useState<'manual' | 'page' | null>(null);
  const many = manuals.length > 1;
  const long = current.pages.length > 5;
  if (!many && !long) return null;
  function show(next: typeof tool) {
    Keyboard.dismiss();
    setTool(next);
  }

  return (
    <View style={styles.actions}>
      {many ? <Button label={libraryText.manualCount(manuals.length)} variant="quiet" iconRight="chevron-down" onPress={() => show('manual')} /> : null}
      {long ? <Button label={libraryText.goToPage} variant="quiet" onPress={() => show('page')} /> : null}
      {tool === 'manual' ? (
        <ManualPicker manuals={manuals} current={current} onClose={() => show(null)}
          onChoose={id => { show(null); onChoose(id); }} />
      ) : null}
      {tool === 'page' ? <JumpToPage key={current.id} manual={current} onClose={() => show(null)} /> : null}
    </View>
  );
}

export type ManualChoice = Pick<Manual, 'id' | 'title'>;

export function SavedManualFilter({ manuals, selected, onChange }: {
  manuals: Manual[];
  selected: ManualChoice | null;
  onChange: (manual: ManualChoice | null) => void;
}) {
  const [open, setOpen] = useState(false);
  if (selected) {
    return (
      <View style={styles.filter}>
        <Text variant="subhead" style={{ flexShrink: 1 }} numberOfLines={2}>{selected.title}</Text>
        <IconButton label={libraryText.clearFilter} icon="close" onPress={() => onChange(null)} />
      </View>
    );
  }
  if (manuals.length < 2) return null;
  return (
    <>
      <Chip label={commonText.manual} icon="chevron-down" onPress={() => setOpen(true)}
        accessibilityHint={libraryText.filterPrompt} />
      {open && <ManualPicker manuals={manuals} onClose={() => setOpen(false)} onChoose={id => {
        setOpen(false);
        const item = manuals.find(m => m.id === id);
        if (item) onChange({ id, title: item.title });
      }} />}
    </>
  );
}

function ManualPicker({ manuals, current, onChoose, onClose }: {
  manuals: Manual[];
  current?: Manual;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const input = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const matches = manuals.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Sheet visible title={current ? libraryText.chooseManual : libraryText.searchManual} onClose={onClose} fillHeight={manuals.length > 12}>
      {manuals.length > 12 ? (
        <SearchField input={input} label={libraryText.searchManuals} testID="manual-filter" placeholder={libraryText.searchManuals}
          value={query} onChange={value => { setQuery(value); setLimit(12); }} />
      ) : null}
      {matches.slice(0, limit).map(({ id, title, pages }) => {
        const count = libraryText.pageCount(pages.length);
        return (
          <PressableScale key={id} onPress={() => onChoose(id)} accessibilityRole="button" style={styles.choice}
            accessibilityLabel={`${title}, ${count}`} accessibilityState={{ selected: id === current?.id }}>
            <View style={styles.name}>
              <Text variant="bodyStrong">{title}</Text>
              <Text variant="footnote" tone="secondary">{count}</Text>
            </View>
            {id === current?.id ? <Icon name="check" size={22} tint={color.action.primary} /> : null}
          </PressableScale>
        );
      })}
      {!matches.length ? <Text tone="secondary">{libraryText.noManuals}</Text> : null}
      {matches.length > limit ? <Button label={libraryText.moreManuals} variant="quiet" onPress={() => setLimit(limit + 12)} /> : null}
    </Sheet>
  );
}

function JumpToPage({ manual, onClose }: { manual: Manual; onClose: () => void }) {
  const input = useRef<TextInputInstance>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  function submit() {
    const digits = value.trim();
    if (!/^\d+$/.test(digits) || !Number.isSafeInteger(Number(digits)) || Number(digits) < 1) {
      setError(libraryText.whole);
      return;
    }
    const page = manual.pages.find(item => item.number === Number(digits));
    if (!page) {
      setError(libraryText.missingPage(digits));
      return;
    }
    onClose();
    openPage(page.id);
  }
  return (
    <Sheet visible title={libraryText.goToPage} focusOnShow={input} onClose={onClose}>
      <TextField ref={input} label={libraryText.pageNumber} value={value} inputMode="numeric" returnKeyType="go"
        error={error} onChangeText={next => { setValue(next); setError(null); }} onSubmitEditing={submit} />
      <Button label={libraryText.openPage} disabled={!value.trim()} block onPress={submit} />
      <Text variant="subhead" tone="secondary">{manual.title}</Text>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  filter: { flexDirection: 'row', maxWidth: '100%', alignItems: 'center', backgroundColor: color.bg.surface,
    borderRadius: 16, paddingLeft: space.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' },
  choice: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  name: { flex: 1, gap: space.xs },
});
