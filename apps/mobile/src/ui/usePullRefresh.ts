import { useRef, useState } from 'react';

/**
 * React Native floats this indicator over the first lines of content.
 * Show it only for the user's pull, never automatic background reads.
 */
export function usePullRefresh(refresh?: () => Promise<unknown>) {
  const busy = useRef(false);
  const [refreshing, setRefreshing] = useState(false);

  async function onRefresh() {
    if (busy.current || !refresh) return;
    busy.current = true;
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }

  return { refreshing, onRefresh };
}
