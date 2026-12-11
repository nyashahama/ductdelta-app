import * as Network from 'expo-network';
import { useSyncExternalStore } from 'react';

/** Unknown counts as online: the request itself is the real test. */
export function isOnline(state: Network.NetworkState): boolean {
  return state.isConnected !== false && state.isInternetReachable !== false;
}

let current = true;
const listeners = new Set<(online: boolean) => void>();

function publish(online: boolean) {
  if (online !== current) {
    current = online;
    listeners.forEach((listener) => listener(online));
  }
}

let started = false;
export function watchNetwork(): void {
  if (started) {
    return;
  }
  started = true;
  Network.getNetworkStateAsync()
    .then((state) => publish(isOnline(state)))
    .catch(() => undefined);
  Network.addNetworkStateListener((state) => publish(isOnline(state)));
}

export function onlineNow(): boolean {
  return current;
}

export function subscribeNetwork(listener: (online: boolean) => void): () => void {
  watchNetwork();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeNetwork, onlineNow, onlineNow);
}
