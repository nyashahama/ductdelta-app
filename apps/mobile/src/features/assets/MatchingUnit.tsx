import { StyleSheet } from 'react-native';
import Animated, { FadeInDown, ReduceMotion } from 'react-native-reanimated';

import type { Asset } from '@/api/schemas';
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
    <Animated.View style={styles.details} entering={FadeInDown.duration(260).reduceMotion(ReduceMotion.System)}>
      {differentModel ? (
        <Banner tone="unverified" title="Check the model">
          {`The model you entered is ${model.trim()}. The saved unit is ${unit.model_text}.`}
        </Banner>
      ) : checkLabel ? (
        <Banner tone="unverified">Check the make and serial against the label. The scan was uncertain.</Banner>
      ) : null}
      <Card style={[styles.unit, (saved || !!differentModel || checkLabel) && styles.neutral]}>
        {saved
          ? <Tag label="Saved on this phone" tone="unverified" icon="cloud-off-outline" />
          : <Tag label="Already on file" tone="verified" icon="check-decagram" />}
        <Text variant="title3">{equipmentName(unit)}</Text>
        <Text variant="callout" tone="secondary" selectable>
          {[unit.site_name, unit.serial ? `S/N ${unit.serial}` : null].filter(Boolean).join(' · ')}
        </Text>
        {unit.site_address ? <Text variant="callout" tone="secondary" selectable>{unit.site_address}</Text> : null}
        {specs ? <Text variant="callout" tone="secondary">{specs}</Text> : null}
        {site && (site.kind === 'new' || site.id !== unit.site_id) ? (
          <Text variant="callout">This job will use the site on file instead of {site.name}.</Text>
        ) : null}
      </Card>
      {photo ? <NameplatePhoto uri={photo} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  details: { gap: space.lg },
  unit: { gap: space.sm, backgroundColor: color.verified.bg },
  neutral: { backgroundColor: color.bg.surface },
});
