import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { listSites } from '@/api/endpoints';
import type { Site } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { cachedRead } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { Button, Card, color, Icon, PressableScale, radius, Sheet, space, Text, TextField } from '@/ui';

export type SiteChoice = { kind: 'existing'; id: string; name: string; address?: string | null } | { kind: 'new'; name: string; address: string | null };

/** Where the unit is installed: an existing site, or a new one made on this phone. */
export function SitePicker({ value, onChange }: { value: SiteChoice | null; onChange: (site: SiteChoice) => void }) {
  const api = useApi();
  const { cache } = useData();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const sites = useQuery({
    queryKey: ['sites'],
    enabled: open,
    queryFn: () =>
      cachedRead(
        () => listSites(api),
        () => cache.getDoc<{ items: Site[] }>('sites'),
        (page) => cache.putDoc('sites', page),
      ),
    staleTime: 60_000,
  });
  const term = q.trim().toLowerCase();
  const matches = (sites.data?.items ?? []).filter((s) => !term || s.name.toLowerCase().includes(term) || (s.address ?? '').toLowerCase().includes(term));

  function close() {
    setOpen(false);
    setCreating(false);
  }

  return (
    <>
      {value ? (
        <Card tone="outline" onPress={() => setOpen(true)} accessibilityLabel={`Site: ${value.name}. Change`} testID="site-chosen">
          <View style={styles.row}>
            <View style={styles.icon}>
              <Icon name="map-marker-outline" size={22} tint={color.action.primary} />
            </View>
            <View style={styles.text}>
              <Text variant="bodyStrong">{value.name}</Text>
              {value.address ? (
                <Text variant="footnote" tone="secondary">
                  {value.address}
                </Text>
              ) : null}
            </View>
            <Text variant="subhead" tone="action" style={styles.change}>
              Change
            </Text>
          </View>
        </Card>
      ) : (
        <Button label="Choose site" icon="map-marker-plus-outline" variant="secondary" size="large" block onPress={() => setOpen(true)} testID="choose-site" />
      )}

      <Sheet
        visible={open}
        onClose={close}
        title={creating ? 'New site' : 'Choose site'}
        subtitle={creating ? 'Saved with the unit, even offline.' : 'Where is this unit installed?'}
        footer={
          creating ? (
            <Button
              label="Add site"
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
            <Button label="New site" icon="plus" variant="ghost" size="large" block onPress={() => setCreating(true)} testID="new-site" />
          )
        }
      >
        {creating ? (
          <>
            <TextField label="Site name" value={name} onChangeText={setName} placeholder="e.g. Northgate Clinic" maxLength={200} autoFocus testID="site-name" />
            <TextField label="Address" value={address} onChangeText={setAddress} placeholder="Street, city" maxLength={500} hint="Optional" testID="site-address" />
          </>
        ) : (
          <>
            <TextField label="Search sites" value={q} onChangeText={setQ} placeholder="Name or address" autoCorrect={false} />
            {sites.isPending ? (
              <View style={styles.center}>
                <ActivityIndicator color={color.action.primary} />
              </View>
            ) : sites.error ? (
              <Text variant="callout" tone="secondary">
                Sites are not available offline yet. Add a new site instead.
              </Text>
            ) : matches.length === 0 ? (
              <Text variant="callout" tone="secondary">
                {term ? `No sites match “${q.trim()}”.` : 'No sites yet. Add the first one.'}
              </Text>
            ) : (
              matches.map((site) => (
                <PressableScale
                  key={site.id}
                  depth={0.98}
                  onPress={() => {
                    onChange({ kind: 'existing', id: site.id, name: site.name, address: site.address });
                    close();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={site.name}
                  style={styles.option}
                  testID={`site-${site.id}`}
                >
                  <Icon name="map-marker-outline" size={22} tint={color.text.secondary} />
                  <View style={styles.text}>
                    <Text variant="bodyStrong" numberOfLines={1}>
                      {site.name}
                    </Text>
                    {site.address ? (
                      <Text variant="footnote" tone="secondary" numberOfLines={1}>
                        {site.address}
                      </Text>
                    ) : null}
                  </View>
                  {value?.kind === 'existing' && value.id === site.id ? <Icon name="check" size={22} tint={color.action.primary} /> : null}
                </PressableScale>
              ))
            )}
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
  center: { paddingVertical: space.xl, alignItems: 'center' },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingHorizontal: space.md, borderRadius: radius.button, backgroundColor: color.bg.surface },
});
