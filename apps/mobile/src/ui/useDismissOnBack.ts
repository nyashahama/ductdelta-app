import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { BackHandler } from 'react-native';

/** An in-place view gets the first Back press while its route has focus. */
export function useDismissOnBack(active: boolean, dismiss: () => void) {
  useFocusEffect(useCallback(() => {
    if (!active) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss();
      return true;
    });
    return () => back.remove();
  }, [active, dismiss]));
}
