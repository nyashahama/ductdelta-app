import { usePreventRemove } from 'expo-router';
import { useEffect, useState } from 'react';

type Status = 'clean' | 'saving' | 'saved' | 'failed';
type Request = { draft: object; repeat: () => void };

/** Only resume the blocked navigation for the same edit. A different
 * value, another check or a loss of access invalidates the request. */
export function useDraftExit(draft: object | undefined, status: Status | undefined, forgetEdit: () => void) {
  const [request, setRequest] = useState<Request | null>(null);
  const exit = request?.draft === draft ? request : null;
  const pending = draft && (status === 'saving' || status === 'failed') ? status : null;
  const allowExit = usePreventRemove(!!pending, ({ repeat }) => {
    if (draft) setRequest({ draft, repeat });
  });
  useEffect(() => {
    if (exit && !pending) exit.repeat();
  }, [exit, pending]);

  function discard() {
    if (!exit || pending !== 'failed') return;
    forgetEdit();
    setRequest(null);
    exit.repeat();
  }

  return { leaving: exit && pending, keep: () => setRequest(null), discard, allowExit };
}
