import { type NavigationAction, useNavigation, usePreventRemove } from 'expo-router';
import { useEffect, useState } from 'react';

type Status = 'clean' | 'saving' | 'saved' | 'failed';
type Request = { draft: object; action: NavigationAction };

/** Only resume the blocked navigation for the same edit. A different
 * value, another check or a loss of access invalidates the request. */
export function useDraftExit(draft: object | undefined, status: Status | undefined, forgetEdit: () => void) {
  const [request, setRequest] = useState<Request | null>(null);
  const exit = request?.draft === draft ? request : null;
  // Restoring access to the same reading must not revive an old Back.
  if (request && !exit) setRequest(null);
  const pending = draft && (status === 'saving' || status === 'failed') ? status : null;
  const navigation = useNavigation();
  const allowExit = usePreventRemove(!!pending);

  // Expo can report a blocked Back in the same layout pass that marks
  // the write saved. Its guard callback then sees the guard switched off.
  // Keep the listener for the protected edit through that layout pass.
  useEffect(() => {
    if (!pending || !draft) return;
    return navigation.addListener('removePrevented', ({ data }) => {
      setRequest({ draft, action: data.action });
    });
  }, [draft, navigation, pending]);

  useEffect(() => {
    if (exit && !pending) navigation.dispatch(exit.action);
  }, [exit, navigation, pending]);

  function discard() {
    if (!exit || pending !== 'failed') return;
    forgetEdit();
    setRequest(null);
    allowExit();
    navigation.dispatch(exit.action);
  }

  return { leaving: exit && pending, keep: () => setRequest(null), discard, allowExit };
}
