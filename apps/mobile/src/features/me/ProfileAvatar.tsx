import { StyleSheet, View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { color, Icon, Text } from '@/ui';
import { initials } from '@/ui/format';

export function ProfileAvatar({ large = false }: { large?: boolean }) {
  const { user } = useSignedIn();
  const letters = initials(user.name);
  return (
    <View aria-hidden style={[styles.avatar, large && styles.large]} testID="profile-initials">
      {/* Android can shrink auto-fit text to a few pixels at 200% text size.
          Leave room for two wide letters inside this fixed-size badge. */}
      {letters ? (
        <Text tone="inverse" variant={large ? 'title1' : 'headline'} align="center"
          maxFontSizeMultiplier={large ? 1.2 : 1.1} numberOfLines={1}>
          {letters}
        </Text>
      ) : <Icon name="account-outline" tint={color.text.inverse} />}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 43, height: 43, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.primary },
  large: { width: 84, height: 84, borderRadius: 26 },
});
