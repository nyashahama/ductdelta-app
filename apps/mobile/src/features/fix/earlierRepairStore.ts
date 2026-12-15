import { JobDetailSchema, SessionSchema, type User } from '@/api/schemas';
import { sessionRestriction } from '@/features/jobs/jobView';
import { ownsData, type LocalStore } from '@/offline/database';
import type { OutboxRow } from '@/offline/outbox';
import { workOwner } from '@/offline/workOwner';

import type { FixForm } from './fixForm';
import { jobRepairContext, repairDraftKey, savedRepair } from './repairDraftStore';

/** Promote the reviewed job-only draft to a manual report in the current
 * diagnosis. Check the records again under the same lock as the rename.
 * Nothing is sent and a newer report is never replaced. */
export function moveEarlierRepair(
  store: LocalStore, user: Pick<User, 'id' | 'role'>, jobId: string, visitId: string, assetId: string, reviewed: FixForm,
) {
  return store.transaction(async db => {
    if (!await ownsData(db, user.id)) return false;
    const source = repairDraftKey(user.id, 'job', jobId);
    const destination = repairDraftKey(user.id, 'session', visitId);
    const row = await db.getFirstAsync<{ value: string; job: string; visit: string }>(`
      SELECT d.value, j.payload_json AS job, s.payload_json AS visit
        FROM sync_meta d JOIN cached_jobs j ON j.id = ? JOIN cached_sessions s ON s.id = ?
       WHERE d.key = ? AND NOT EXISTS (SELECT 1 FROM sync_meta WHERE key = ?)`,
    [jobId, visitId, source, destination]);
    if (!row) return false;
    const job = JobDetailSchema.parse(JSON.parse(row.job));
    const session = SessionSchema.parse(JSON.parse(row.visit));
    if (job.id !== jobId || job.assigned_to !== user.id || job.asset_id !== assetId || (job.asset && job.asset.id !== assetId) ||
      job.session?.id !== visitId || job.session.job_id !== jobId || session.id !== visitId) return false;
    const rows = await db.getAllAsync<OutboxRow>('SELECT * FROM outbox_mutations WHERE user_id = ?', [workOwner(user.id)]);
    if (sessionRestriction(job, session, user, rows)) return false;

    const previous = savedRepair.parse(JSON.parse(row.value));
    if ((previous.fixCount ?? 0) !== jobRepairContext(job, assetId).fixCount) return false;
    if (previous.assetId !== assetId || previous.proposal !== null || previous.evidence !== null || previous.after !== null) return false;
    // The editor assigns fresh row keys each time it opens. Compare only the stored fields.
    if (JSON.stringify(previous.form) !== JSON.stringify(savedRepair.shape.form.parse(reviewed))) return false;
    const moved = await db.runAsync(`
      UPDATE sync_meta SET key = ?, value = json_set(value, '$.kind', 'session', '$.id', ?)
       WHERE key = ?`, [destination, visitId, source]);
    return moved.changes === 1;
  });
}
