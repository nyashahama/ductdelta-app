import { StyleSheet, View } from 'react-native';

import { useSignedIn } from '@/auth/session';
import { color, Icon, Text } from '@/ui';
import { initials } from '@/ui/format';

export function ProfileAvatar({ large = false }: { large?: boolean }) {
  const { user } = useSignedIn();
  const letters = initials(user.name);
  return (
    <View aria-hidden style={[styles.avatar, large && styles.large]} testID="profile-initials">
      {letters ? <Text tone="inverse" chrome variant={large ? 'title1' : 'headline'} numberOfLines={1} adjustsFontSizeToFit>{letters}</Text>
        : <Icon name="account-outline" tint={color.text.inverse} />}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 43, height: 43, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.primary },
  large: { width: 84, height: 84, borderRadius: 26 },
});
