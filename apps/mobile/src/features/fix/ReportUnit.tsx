import { View } from 'react-native';

import { commonText } from '@/messages';
import { Text } from '@/ui';

/** Keep the full serial together on short lines. A report can concern one
 * of several identical units at the same site. */
export function ReportUnit({ name, serial, order }: {
  name?: string | null;
  serial?: string | null;
  order?: string | null;
}) {
  const number = serial?.trim();
  if (!name && !number && !order) return null;
  return (
    <View>
      {name ? <Text variant="subhead" tone="secondary">{name}</Text> : null}
      {number ? <Text variant="smallStrong" accessibilityLabel={commonText.serialSpoken(number)}>{commonText.serialShort(number)}</Text> : null}
      {order ? <Text variant="subhead" tone="secondary">{commonText.workOrder(order)}</Text> : null}
    </View>
  );
}
