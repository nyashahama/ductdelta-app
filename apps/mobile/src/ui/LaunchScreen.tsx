import { StatusBar } from 'expo-status-bar';
import { Image, View } from 'react-native';

import { navigationText } from '@/messages';

import { color } from './tokens';

export function LaunchScreen() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.action.primary }}>
      <StatusBar style="light" />
      <Image source={require('../../assets/splash-icon.png')} style={{ width: 210, height: 210 }} accessibilityLabel={navigationText.appLabel} />
    </View>
  );
}
