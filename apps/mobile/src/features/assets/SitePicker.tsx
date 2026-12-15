import { useRef, useState } from 'react';
import { Keyboard, StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';

import { listSites } from '@/api/endpoints';
import type { Site } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { assetText, commonText } from '@/messages';
import type { SiteChoice } from '@/offline/siteDrafts';
import { useData } from '@/offline/DataProvider';
import { Button, Card, color, Icon, PressableScale, radius, Sheet, space, Text, TextField } from '@/ui';
import { SearchField } from '@/ui/SearchField';
import { useKeyboardOpen } from '@/ui/useKeyboardOpen';

import { DirectoryResults } from './DirectoryResults';

export type { SiteChoice } from '@/offline/siteDrafts';

/** Where the unit is installed: an existing site, or a new one made on this phone. */
export function SitePicker({ value, onChange, onClear, primary = false, disabled }: {
  value: SiteChoice | null;
  onChange: (site: SiteChoice) => void;
  onClear?: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  const api = useApi();
  const { width, fontScale } = useWindowDimensions();
  const tight = width / fontScale < 344;
  const { cache } = useData();
  const keyboardOpen = useKeyboardOpen();
  const input = useRef<TextInputInstance>(null);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  function choose() {
    // Release the previous Android text field before the dialog takes focus.
    Keyboard.dismiss();
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setQ('');
    setCreating(false);
  }

  const siteActions = (
    <>
      <Button label={commonText.newSite} icon="plus" variant="ghost" size="large" block onPress={() => setCreating(true)} testID="new-site" />
      {value && onClear ? (
        <Button label={assetText.leaveBlank} variant="quiet" block onPress={() => {
          setName('');
          setAddress('');
          onClear();
          close();
        }} />
      ) : null}
    </>
  );

  return (
    <>
      {value ? (
        <Card tone="outline" onPress={disabled ? undefined : choose} accessibilityLabel={assetText.changeSite(value.name, value.address)} testID="site-chosen">
          <View style={styles.row}>
            {!tight ? (
              <View style={styles.icon}>
                <Icon name="map-marker-outline" size={22} tint={color.action.primary} />
              </View>
            ) : null}
            <View style={styles.text}>
              <Text variant="bodyStrong">{value.name}</Text>
              {value.address ? (
                <Text variant="footnote" tone="secondary">
                  {value.address}
                </Text>
              ) : null}
              {tight ? <Text variant="subhead" tone="action" style={styles.change}>{commonText.change}</Text> : null}
            </View>
            {!tight ? <Text variant="subhead" tone="action" style={styles.change}>{commonText.change}</Text> : null}
          </View>
        </Card>
      ) : (
        <Button label={assetText.chooseSite} disabled={disabled} icon="map-marker-plus-outline" variant={primary ? 'primary' : 'secondary'} size="large" block onPress={choose} testID="choose-site" />
      )}

      <Sheet
        visible={open}
        fillHeight={!creating}
        onClose={close}
        title={creating ? commonText.newSite : assetText.chooseSite}
        subtitle={creating && !keyboardOpen ? assetText.saveOffline : undefined}
        footer={
          creating ? (
            <Button
              label={assetText.addSite}
              size="large"
              block
              disabled={!name.trim()}
              onPress={() => {
                onChange({ kind: 'new', name: name.trim(), address: address.trim() || null });
                close();
              }}
              testID="add-site"
            />
          ) : (
            keyboardOpen ? null : siteActions
          )
        }
      >
        {creating ? (
          <>
            <TextField label={assetText.siteName} value={name} onChangeText={setName} placeholder={assetText.exampleSite} maxLength={200} autoFocus testID="site-name" />
            <TextField label={commonText.address} value={address} onChangeText={setAddress} placeholder={assetText.addressHint} maxLength={500} hint={commonText.optional} testID="site-address" />
          </>
        ) : (
          <>
            <SearchField input={input} label={assetText.findSites} value={q} onChange={setQ} placeholder={assetText.siteHint} maxLength={200} testID="site-search" />
            <DirectoryResults<Site> name="sites" visible={open} search={q}
              fetchPage={(term, cursor, signal) => listSites(api, term || undefined, cursor, signal)}
              readSaved={term => cache.savedSites(term)}
              remember={items => cache.rememberDirectory('sites', items)}
              render={site => (
                <PressableScale
                  depth={0.98}
                  onPress={() => {
                    onChange({ kind: 'existing', id: site.id, name: site.name, address: site.address, version: site.version });
                    close();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={[site.name, site.address].filter(Boolean).join(', ')}
                  style={styles.option}
                  testID={`site-${site.id}`}
                >
                  <Icon name="map-marker-outline" size={22} tint={color.text.secondary} />
                  <View style={styles.text}>
                    <Text variant="bodyStrong">
                      {site.name}
                    </Text>
                    {site.address ? (
                      <Text variant="footnote" tone="secondary">
                        {site.address}
                      </Text>
                    ) : null}
                  </View>
                  {value?.kind === 'existing' && value.id === site.id ? <Icon name="check" size={22} tint={color.action.primary} /> : null}
                </PressableScale>
              )}
            />
            {keyboardOpen && siteActions}
          </>
        )}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  change: { fontWeight: '700' },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.button, backgroundColor: color.bg.surface },
});
