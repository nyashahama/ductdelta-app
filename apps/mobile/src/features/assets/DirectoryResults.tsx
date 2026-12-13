import { useInfiniteQuery } from '@tanstack/react-query';
import { Fragment, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { describeError, NetworkError, retryableRead } from '@/api/errors';
import { cachedRead, type Cached } from '@/offline/cache';
import { useOnline } from '@/offline/network';
import { Button, color, space, Text } from '@/ui';
import { useDebounced } from '@/ui/useDebounced';

type Page<T> = { items: T[]; next_cursor?: string | null };

type Props<T> = {
  name: 'sites' | 'assets';
  visible: boolean;
  search: string;
  fetchPage: (term: string, cursor: string | null, signal: AbortSignal) => Promise<Page<T>>;
  readSaved: (term: string) => Promise<Cached<Page<T>> | null>;
  remember: (items: T[]) => Promise<void>;
  render: (item: T) => ReactNode;
};

// The keyboard-aware sheet owns scrolling. Limit the mounted rows, never the search.
const savedBatchSize = 50;

function SavedRows<T extends { id: string }>({ items, label, render }: {
  items: T[];
  label: string;
  render: (item: T) => ReactNode;
}) {
  const [limit, setLimit] = useState(savedBatchSize);
  return (
    <>
      {items.slice(0, limit).map(item => <Fragment key={item.id}>{render(item)}</Fragment>)}
      {limit < items.length && (
        <Button label={`More ${label}`} variant="ghost" block onPress={() => setLimit(previous => previous + savedBatchSize)} />
      )}
    </>
  );
}

export function DirectoryResults<T extends { id: string }>({ name, visible, search, fetchPage, readSaved, remember, render }: Props<T>) {
  const online = useOnline();
  const term = useDebounced(search.trim(), 250);
  const label = name === 'sites' ? 'sites' : 'units';
  const settled = term === search.trim();
  const query = useInfiniteQuery({
    queryKey: [name, 'lookup', term, online],
    enabled: visible && settled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<Cached<Page<T>>> => {
      if (!online) return (await readSaved(term)) ?? { items: [] };
      return cachedRead(
        () => fetchPage(term, pageParam, signal),
        () => pageParam ? Promise.resolve(null) : readSaved(term),
        page => remember(page.items),
        'directory',
      );
    },
    getNextPageParam: page => page.next_cursor || undefined,
    // Dispatch can move a unit or change its address between two searches.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  if (!settled || query.isPending || query.isRefetching) {
    return <ActivityIndicator color={color.action.primary} accessibilityLabel={`Finding ${label}`} />;
  }
  const pages = query.isError && !retryableRead(query.error) ? [] : query.data?.pages ?? [];
  const saved = !online || !!pages[0]?._offline;
  const items = new Map(pages.flatMap(page => page.items.map(item => [item.id, item] as const)));
  return (
    <>
      {saved && (
        <View style={styles.heading}>
          <Text variant="subhead" tone="secondary" accessibilityRole="header" style={styles.scope}>
            {`${online ? '' : 'Offline · '}Saved ${label}`}
          </Text>
          {online && !query.error && (
            <Button label="Retry full list" variant="quiet" onPress={() => void query.refetch()} />
          )}
        </View>
      )}
      {!query.error && !items.size && (
        <Text variant="callout" tone="secondary">
          {term ? `No ${saved ? 'saved ' : ''}${label} match “${term}”.` : `No ${saved ? 'saved ' : ''}${label} yet.`}
          {!online ? ' Reconnect to search the full list.' : null}
        </Text>
      )}
      {saved ? <SavedRows key={term} items={[...items.values()]} label={label} render={render} /> :
        Array.from(items.values(), item => <Fragment key={item.id}>{render(item)}</Fragment>)}
      {query.error ? (
        <>
          <Text variant="callout" tone="danger">
            {query.error instanceof NetworkError ? `Could not load ${label}. Check your connection.` : describeError(query.error)}
          </Text>
          <Button label="Try again" variant="ghost" icon="refresh" onPress={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} />
        </>
      ) : !saved && query.hasNextPage ? (
        <Button label={`More ${label}`} variant="ghost" block loading={query.isFetchingNextPage}
          onPress={() => void query.fetchNextPage()} testID={`more-${name}`} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  scope: { flex: 1 },
});
