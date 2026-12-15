import { useCallback, useEffect, useState } from 'react';

import { commonText, timeText } from '@/messages';

export function waitLabel(seconds: number) {
  return seconds < 60 ? timeText.shortSeconds(seconds) : timeText.shortMinutes(Math.ceil(seconds / 60));
}

// Compare against a deadline since mobile timers can pause in the background.
export function useRetryDelay(scope = '') {
  const [wait, setWait] = useState<{ scope: string; until: number; seconds: number }>();
  const running = !!wait;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setWait(current => current && current.until > now
        ? { ...current, seconds: Math.ceil((current.until - now) / 1000) } : undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [running]);
  const start = useCallback((seconds: number) => {
    setWait(seconds > 0 ? { scope, seconds, until: Date.now() + seconds * 1000 } : undefined);
  }, [scope]);
  return [wait?.scope === scope ? wait.seconds : 0, start] as const;
}

/** Replace the action label until it is safe to offer a manual retry. */
export function useRetryLabel(scope: string) {
  const [seconds, delay] = useRetryDelay(scope);
  return [seconds ? commonText.retryIn(waitLabel(seconds)) : null, delay] as const;
}
