import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

function subscribe(listener: () => void): () => void {
  const subscription = AppState.addEventListener('change', listener);
  return () => subscription.remove();
}

/** iOS reports "inactive" for a pulled-down control centre; only background counts as away. */
function foreground(): boolean {
  return AppState.currentState !== 'background';
}

export function useAppActive(): boolean {
  return useSyncExternalStore(subscribe, foreground, foreground);
}
