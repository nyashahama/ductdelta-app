import type { NetworkState } from 'expo-network';

import { onlineNow, subscribeNetwork } from './network';

let mockChange: (next: Partial<NetworkState>) => void;
let mockInitial: (initial: Partial<NetworkState>) => void;
jest.mock('expo-network', () => ({
  getNetworkStateAsync: () => new Promise(resolve => { mockInitial = resolve; }),
  addNetworkStateListener: (handle: typeof mockChange) => { mockChange = handle; },
}));

it('keeps the latest connection event when the startup check finishes late', async () => {
  const listener = jest.fn();
  const unsubscribe = subscribeNetwork(listener);
  try {
    mockChange({ isConnected: false });
    mockInitial({ isConnected: true, isInternetReachable: true });
    await Promise.resolve();
    expect(onlineNow()).toBe(false);
    expect(listener.mock.calls).toEqual([[false]]);
    mockChange({ isConnected: true, isInternetReachable: false });
    mockChange({ isConnected: true, isInternetReachable: true });
    expect(listener.mock.calls).toEqual([[false], [true]]);
  } finally {
    unsubscribe();
  }
});
