import { StyleSheet, View } from 'react-native';

import type { Asset } from '@/api/schemas';
import { assetText, commonText, syncText } from '@/messages';
import { Banner, Card, color, space, Tag, Text } from '@/ui';
import { equipmentName } from '@/ui/format';

import { NameplatePhoto } from './NameplatePhoto';
import type { SiteChoice } from './SitePicker';

type Props = {
  unit: Asset;
  saved: boolean;
  site: SiteChoice | null;
  model: string;
  photo?: string;
  checkLabel: boolean;
};

/** Make and serial identify a candidate. The technician still checks the actual equipment. */
export function MatchingUnit({ unit, saved, site, model, photo, checkLabel }: Props) {
  const differentModel = model.trim() && model.trim().toLowerCase() !== unit.model_text.trim().toLowerCase();
  const specs = [unit.refrigerant, unit.voltage].filter(Boolean).join(' · ');
  return (
    <View style={styles.details}>
      {differentModel ? (
        <Banner tone="unverified" title={assetText.checkModel}>
          {assetText.differentModel(model.trim(), unit.model_text)}
        </Banner>
      ) : checkLabel ? (
        <Banner tone="unverified">{assetText.uncertain}</Banner>
      ) : null}
      <Card style={[styles.unit, (saved || !!differentModel || checkLabel) && styles.neutral]}>
        {saved
          ? <Tag label={syncText.savedOnPhone} tone="unverified" icon="cloud-off-outline" />
          : <Tag label={assetText.onFile} tone="verified" icon="check-decagram" />}
        <Text variant="title3">{equipmentName(unit)}</Text>
        <Text variant="callout" tone="secondary" selectable>
          {[unit.site_name, unit.serial ? commonText.serialShort(unit.serial) : null].filter(Boolean).join(' · ')}
        </Text>
        {unit.site_address ? <Text variant="callout" tone="secondary" selectable>{unit.site_address}</Text> : null}
        {specs ? <Text variant="callout" tone="secondary">{specs}</Text> : null}
        {site && (site.kind === 'new' || site.id !== unit.site_id) ? (
          <Text variant="callout">{assetText.switchSite(site.name, site.address)}</Text>
        ) : null}
      </Card>
      {photo ? <NameplatePhoto uri={photo} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  details: { gap: space.lg },
  unit: { gap: space.sm, backgroundColor: color.verified.bg },
  neutral: { backgroundColor: color.bg.surface },
});
