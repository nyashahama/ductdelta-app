import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export function useKeyboardOpen() {
  const [keyboardOpen, setKeyboardOpen] = useState(() => Platform.OS !== 'web' && Keyboard.isVisible());
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const opened = Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true));
    const closed = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    return () => { opened.remove(); closed.remove(); };
  }, []);

  return keyboardOpen;
}
