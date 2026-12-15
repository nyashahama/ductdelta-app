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

let pending: Promise<boolean | null> | undefined;

/** Read the radio again after a missed event. A live event always wins. */
export function refreshNetwork(): Promise<boolean | null> {
  if (pending) return pending;
  const read: Promise<boolean | null> = Network.getNetworkStateAsync().then(
    (state) => {
      if (pending === read) publish(isOnline(state));
      return current;
    },
    () => pending === read ? null : current,
  ).finally(() => {
    if (pending === read) pending = undefined;
  });
  pending = read;
  return read;
}

let started = false;
export function watchNetwork(): void {
  if (started) {
    return;
  }
  started = true;
  Network.addNetworkStateListener((state) => {
    pending = undefined;
    publish(isOnline(state));
  });
  void refreshNetwork();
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
