import type { SessionWithEvents } from '@/api/schemas';
import { Banner, Text } from '@/ui';
import { equipmentName } from '@/ui/format';

import type { SessionView } from './model';
import { StepHistory } from './StepHistory';
import type { VisitEntry } from './visitEvidence';
import { VisitIssue, VisitNotes } from './VisitNotes';

export function VisitLogContents({ view, entries, saved, equipment, jobAssetId, correction }: {
  view: SessionView;
  entries: VisitEntry[];
  saved: boolean;
  equipment?: SessionWithEvents['equipment_at_start'] | null;
  jobAssetId?: string | null;
  correction?: { seq: number; open: () => void };
}) {
  const ended = view.status === 'abandoned';
  const active = view.status === 'active' || view.status === 'concluded';
  return (
    <>
      {saved && <Banner tone="info">Showing the saved visit log.</Banner>}
      {ended && !equipment ? <Banner tone="info">Original equipment unavailable.</Banner>
        : ended && equipment && jobAssetId && equipment.id !== jobAssetId ? (
          <Banner tone="info">The job now has a different unit. This log shows the original equipment.</Banner>
        ) : null}
      <StepHistory steps={view.steps} correctableSeq={active ? correction?.seq : undefined} onCorrect={correction?.open} />
      {view.symptom ? (
        <VisitIssue text={view.symptom} equipment={equipmentName(equipment)} serial={equipment?.serial} />
      ) : null}
      <VisitNotes entries={entries} />
      {!view.steps.some(step => step.response) && !entries.length ? (
        <Text variant="body" tone="secondary">{active ? 'Your answers, notes and photos will appear here.' : 'No answers or notes recorded.'}</Text>
      ) : null}
    </>
  );
}
