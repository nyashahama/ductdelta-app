import { Keyboard, Platform } from 'react-native';

/** Android can keep a field focused after Back closes the keyboard. RN
 * focuses the field immediately after onPress, but skips an already
 * focused input. Release stale focus only on an intentional second tap. */
export function releaseHiddenFocus(focused: boolean) {
  if (focused && Platform.OS === 'android' && !Keyboard.isVisible()) Keyboard.dismiss();
}
