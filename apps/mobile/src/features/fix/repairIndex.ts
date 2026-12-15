import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, type Href } from 'expo-router';
import { useCallback } from 'react';

import { useSignedIn } from '@/auth/session';
import { useData } from '@/offline/DataProvider';

import { readRepairIndex, type RepairIndex } from './repairDraftStore';

export function useRepairIndex() {
  const { store } = useData();
  const { user } = useSignedIn();
  const client = useQueryClient();
  // Returning from the form also covers a save made just before pressing Back.
  useFocusEffect(useCallback(() => {
    void client.invalidateQueries({ queryKey: ['repair-index', user.id] });
  }, [client, user.id]));
  return useQuery({
    queryKey: ['repair-index', user.id],
    queryFn: () => readRepairIndex(store, user.id),
    networkMode: 'always',
  }).data;
}

export function earlierRepairRoute(jobId: string, visitId: string): Href {
  return { pathname: '/session/[id]/close', params: { id: visitId, priorJob: jobId } };
}

export function sessionDraftRoute(index: RepairIndex | undefined, id: string): Href | null {
  const mode = index?.session[id];
  if (!mode) return null;
  return { pathname: '/session/[id]/close', params: mode === 'manual' ? { id, manual: '1' } : { id } };
}
