import { useEffect, useState } from 'react';

import { useData } from '@/offline/DataProvider';
import { fileExists, previewUri } from '@/offline/files';
import type { Outbox, OutboxRow } from '@/offline/outbox';

/** Read an unsent label from its owning queue, never from a route or a server path. */
export function useRefusedLabel(row: OutboxRow, hasPhoto: boolean) {
  const { outbox } = useData();
  const { id, resource_id: job } = row;
  const [saved, setSaved] = useState<{ outbox: Outbox; id: string; job: string; uri: string | null }>();
  useEffect(() => {
    if (!hasPhoto) return;
    let active = true;
    void outbox.refusedLabel(job, id).then(file => {
      if (active) setSaved({ outbox, id, job, uri: file && fileExists(file) ? previewUri(file) : null });
    }).catch(() => { if (active) setSaved({ outbox, id, job, uri: null }); });
    return () => { active = false; };
  }, [hasPhoto, id, job, outbox]);
  const photo = hasPhoto && saved?.outbox === outbox && saved.id === id && saved.job === job ? saved.uri : undefined;
  return { photo, unavailable: () => setSaved({ outbox, id, job, uri: null }) };
}
