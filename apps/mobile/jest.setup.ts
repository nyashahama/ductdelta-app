import { notifyManager } from '@tanstack/react-query';
import { act } from 'react';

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
