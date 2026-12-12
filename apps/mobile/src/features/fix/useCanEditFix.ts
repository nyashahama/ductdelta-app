import { useCallback, useSyncExternalStore } from 'react';

import type { User } from '@/api/schemas';

import { canEditFix, type EditAccess } from './fixRecord';

/** An open report can outlive its edit window without another API response. */
export function useCanEditFix(
  record: EditAccess | undefined,
  user: Pick<User, 'id' | 'role'>,
) {
  const deadline = record && user.role === 'tech' ? Date.parse(record.editable_until) : null;
  const subscribe = useCallback((notify: () => void) => {
    if (!deadline || deadline <= Date.now()) return () => undefined;
    const timer = setTimeout(notify, deadline - Date.now());
    return () => clearTimeout(timer);
  }, [deadline]);
  const read = () => !!record && canEditFix(record, user);
  return useSyncExternalStore(subscribe, read, read);
}
