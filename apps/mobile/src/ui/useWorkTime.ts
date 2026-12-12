import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';

import { useAppActive } from '@/offline/appState';

import { workTime } from './workTime';

const utc = workTime('UTC');
export const WorkTimeContext = createContext({ ...utc, today: utc.todayLabel() });

function watchDay(check: () => void) {
  const timer = setInterval(check, 60_000);
  return () => clearInterval(timer);
}

function paused() {
  return () => undefined;
}

/** Share the clock across all rows. Only a change of day or company invalidates it. */
export function useWorkCalendar(zone: string) {
  const active = useAppActive();
  const dates = useMemo(() => zone === 'UTC' ? utc : workTime(zone), [zone]);
  const today = useSyncExternalStore(active ? watchDay : paused, dates.todayLabel, dates.todayLabel);
  return useMemo(() => ({ ...dates, today }), [dates, today]);
}

export function useWorkTime() {
  return useContext(WorkTimeContext);
}
