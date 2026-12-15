import { Keyboard, Platform } from 'react-native';

/** Android can keep a field focused after Back closes the keyboard. RN
 * focuses the field immediately after onPress, but skips an already
 * focused input. Release stale focus only when the user taps the field
 * or its clear button to type again. */
export function releaseHiddenFocus(focused: boolean) {
  if (focused && Platform.OS === 'android' && !Keyboard.isVisible()) Keyboard.dismiss();
}
