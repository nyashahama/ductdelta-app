import { notifyManager } from '@tanstack/react-query';
import { act } from 'react';
import { FlatList, ScrollView } from 'react-native';

// These components load React Native's scrolling and animation modules
// lazily. Transform them during setup, outside the first render and waitFor.
void ScrollView;
void FlatList;

// React Native Testing Library manages its own waitFor loop. Wrap the
// separate, synchronous query notifications that run between user actions.
notifyManager.setNotifyFunction(notify => {
  if (globalThis.IS_REACT_ACT_ENVIRONMENT) act(notify);
  else notify();
});

// jest-expo stubs native modules. Give expo-crypto real randomness so IDs made
// in the same millisecond stay unique, as they are on a device.
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  getRandomValues: <T extends ArrayBufferView>(array: T): T => crypto.getRandomValues(array as never) as T,
  randomUUID: () => crypto.randomUUID(),
}));
