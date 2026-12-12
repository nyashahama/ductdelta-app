import type { NetworkState } from 'expo-network';

import { onlineNow, refreshNetwork, subscribeNetwork, watchNetwork } from './network';

let mockChange: (next: Partial<NetworkState>) => void;
let mockInitial: (initial: Partial<NetworkState>) => void;
let mockError: (error: Error) => void;
jest.mock('expo-network', () => ({
  getNetworkStateAsync: () => new Promise((resolve, reject) => { mockInitial = resolve; mockError = reject; }),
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

it('recovers a missed reconnect and triggers the normal online subscribers once', async () => {
  const listener = jest.fn();
  const unsubscribe = subscribeNetwork(listener);
  try {
    mockChange({ isConnected: false });
    const first = refreshNetwork();
    const second = refreshNetwork();
    mockInitial({ isConnected: true, isInternetReachable: true });
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    mockChange({ isConnected: true });
    expect(listener.mock.calls).toEqual([[false], [true]]);
  } finally {
    unsubscribe();
  }
});

it('can check again after a failed read without reporting a false reconnect', async () => {
  watchNetwork();
  mockChange({ isConnected: false });
  const failed = refreshNetwork();
  mockError(new Error('Connection state unavailable'));
  await expect(failed).resolves.toBeNull();
  expect(onlineNow()).toBe(false);

  const offline = refreshNetwork();
  mockInitial({ isConnected: true, isInternetReachable: false });
  await expect(offline).resolves.toBe(false);

  const stale = refreshNetwork();
  mockChange({ isConnected: true });
  mockInitial({ isConnected: false });
  await expect(stale).resolves.toBe(true);
  expect(onlineNow()).toBe(true);
});
