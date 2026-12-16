import type { z } from 'zod';

import { uuidv7 } from '@/api/ids';
import { AssetSchema, type Problem } from '@/api/schemas';

import { repairDraftKey } from '@/features/fix/repairDraftStore';
import { errorText, syncText } from '@/messages';

import { ownsData, type LocalStore, type SqlDatabase } from './database';
import { refusedNameplate } from './duplicateUnit';
import { fileExists } from './files';
import { prepareUnitReplacement, reviewUnit, type UnitReplacement } from './replaceUnit';
import { correctedCheck, refusedCheck, type ServiceCorrection } from './repairCheck';
import { newJobDraftKey, siteDraftKey, type SiteChoice } from './siteDrafts';
import { workOwner } from './workOwner';

export type RetryOptions = { withoutPhoto: UnitReplacement } | { correction: ServiceCorrection };
export type MutationMethod = 'POST' | 'PATCH';
export type MutationStatus = 'pending' | 'syncing' | 'needs_attention';
export type AttachmentKind = 'photo' | 'audio';

export type AttachmentInput = {
  localRef: string;
  kind: AttachmentKind;
  contentType: string;
  localUri: string;
  bytes: number;
  /** Completed in this form before it handed the file to the queue. */
  uploadedKey?: string;
};

// A saved selection can outlive the equipment directory. New units and
// older queues have only the fields that were known at selection time.
export const UnitPreviewSchema = AssetSchema.partial({ site_id: true, version: true, has_manuals: true });
export type UnitPreview = z.infer<typeof UnitPreviewSchema>;

export type MutationInput = {
  id: string;
  resourceId: string;
  method: MutationMethod;
  path: string;
  ifMatch?: string;
  idempotencyKey?: string;
  body: Record<string, unknown>;
  attachments?: AttachmentInput[];
  /** Display only. The API receives the asset ID in body. */
  unitPreview?: UnitPreview;
};

export type Submission = MutationInput & {
  /** Insert dependent writes in order, sharing the final change's resource. */
  before?: Omit<MutationInput, 'resourceId'>[];
  siteDraft?: SiteChoice | null;
  /** Local confirmation only. Never replayed as part of the job PATCH. */
  replaceUnit?: UnitReplacement;
};

export type OutboxRow = {
  seq: number;
  id: string;
  resource_id: string;
  method: MutationMethod;
  path: string;
  if_match: string | null;
  idempotency_key: string | null;
  body_json: string;
  unit_preview_json?: string | null;
  status: MutationStatus;
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  server_current: string | null;
  created_at: string;
};

export type AttachmentRow = {
  local_ref: string;
  mutation_id: string;
  kind: AttachmentKind;
  content_type: string;
  local_uri: string;
  bytes: number;
  uploaded_key: string | null;
  created_at: string;
};

type OutboxStatus = { pending: number; needsAttention: number; lastSyncedAt: number | null };

export const localRefPrefix = 'local://';

export class Outbox {
  private readonly owner: string | null;

  constructor(
    private readonly store: LocalStore,
    private readonly userId: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.owner = userId && workOwner(userId);
  }

  async enqueue(input: Submission): Promise<string[]> {
    const createdAt = this.now().toISOString();
    return this.store.transaction(async (db) => {
      if (!this.userId || !await ownsData(db, this.userId)) throw new Error(syncText.signInToSave);
      const released: string[] = [];
      if (input.replaceUnit) {
        const replaced = await prepareUnitReplacement(db, this.userId, input);
        for (const id of replaced) released.push(...await this.remove(db, id));
      }
      if (input.method === 'POST' && input.path === '/v1/jobs') {
        await db.runAsync("DELETE FROM sync_meta WHERE key = ? AND json_extract(value, '$.id') = ?",
          [newJobDraftKey(this.userId), input.resourceId]);
        if (input.siteDraft) {
          await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
            [siteDraftKey(this.userId, input.resourceId), JSON.stringify(input.siteDraft)]);
        }
      }
      // Transfer the draft to durable queued work in the same transaction.
      const close = /^\/v1\/(jobs|sessions)\/([^/]+)\/close$/.exec(input.path);
      if (input.method === 'POST' && close && close[2] === input.resourceId) {
        const kind = close[1] === 'jobs' ? 'job' : 'session';
        await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [repairDraftKey(this.userId, kind, input.resourceId)]);
      }
      for (const item of [...(input.before ?? []), input]) {
        await db.runAsync(
          `INSERT INTO outbox_mutations (user_id, id, resource_id, method, path, if_match, idempotency_key, body_json, unit_preview_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [this.owner, item.id, input.resourceId, item.method, item.path, item.ifMatch ?? null, item.idempotencyKey ?? null, JSON.stringify(item.body),
            item.unitPreview ? JSON.stringify(UnitPreviewSchema.parse(item.unitPreview)) : null, createdAt],
        );
        for (const a of item.attachments ?? []) {
          await db.runAsync(
            `INSERT INTO local_attachments (local_ref, mutation_id, kind, content_type, local_uri, bytes, uploaded_key, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [a.localRef, item.id, a.kind, a.contentType, a.localUri, a.bytes, a.uploadedKey ?? null, createdAt],
          );
        }
      }
      return released;
    });
  }

  /** Mutations ready to send, oldest first. */
  pending(limit: number): Promise<OutboxRow[]> {
    return this.store.all<OutboxRow>(`SELECT * FROM outbox_mutations WHERE user_id = ? AND status = 'pending' ORDER BY seq LIMIT ?`, [this.owner, limit]);
  }

  rows(ids: string[]): Promise<OutboxRow[]> {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }
    return this.store.all<OutboxRow>(`SELECT * FROM outbox_mutations WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY seq`, [this.owner, ...ids]);
  }

  all(): Promise<OutboxRow[]> {
    return this.store.all<OutboxRow>('SELECT * FROM outbox_mutations WHERE user_id = ? ORDER BY seq', [this.owner]);
  }

  get(id: string): Promise<OutboxRow | null> {
    return this.store.first<OutboxRow>('SELECT * FROM outbox_mutations WHERE user_id = ? AND id = ?', [this.owner, id]);
  }

  // Keep a photo readable through upload, until the visit acknowledges it.
  // Never trust a file path or storage key from the rendered event.
  visitPhoto(sessionId: string, eventId: string, source: 'queued' | 'refused' = 'queued'): Promise<string | null> {
    return this.store.write(async db => {
      if (!await ownsData(db, this.userId)) return null;
      const row = await db.getFirstAsync<{ local_uri: string }>(
        `SELECT a.local_uri FROM local_attachments a JOIN outbox_mutations m ON a.mutation_id = m.id
         WHERE m.user_id = ? AND m.resource_id = ? AND m.id = ? AND m.method = 'POST' AND m.path = ?
           AND a.kind = 'photo'
           AND ((? = 'queued' AND m.status IN ('pending', 'syncing'))
             OR (? = 'refused' AND m.status = 'needs_attention' AND (
               (m.last_status_code = 404 AND m.last_error GLOB 'upload_not_found:*' AND a.uploaded_key IS NULL)
               OR (m.last_status_code = 409 AND m.last_error GLOB 'invalid_transition:*' AND a.uploaded_key IS NOT NULL))))
           AND json_extract(m.body_json, '$.id') = m.id AND json_extract(m.body_json, '$.kind') = 'photo'
           AND json_extract(m.body_json, '$.payload.key') = coalesce(a.uploaded_key, a.local_ref)`,
        [this.owner, sessionId, eventId, `/v1/sessions/${sessionId}/events`, source, source],
      );
      return row?.local_uri ?? null;
    });
  }

  /** A nameplate stays private to the local unit change until it is resolved. */
  refusedLabel(jobId: string, creationId: string): Promise<string | null> {
    return this.store.write(async db => {
      if (!await ownsData(db, this.userId)) return null;
      const row = await db.getFirstAsync<{ local_uri: string }>(
        `SELECT a.local_uri FROM local_attachments a JOIN outbox_mutations m ON a.mutation_id = m.id
         WHERE m.user_id = ? AND m.resource_id = ? AND m.id = ? AND m.method = 'POST' AND m.path = '/v1/assets'
           AND m.status = 'needs_attention' AND a.kind = 'photo'
           AND (m.last_status_code = 409 OR (m.last_status_code = 404 AND m.last_error GLOB 'upload_not_found:*'))
           AND json_extract(m.body_json, '$.nameplate_photo_key') = coalesce(a.uploaded_key, a.local_ref)`,
        [this.owner, jobId, creationId],
      );
      return row?.local_uri ?? null;
    });
  }

  attachments(mutationIds: string[]): Promise<AttachmentRow[]> {
    if (mutationIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.store.all<AttachmentRow>(
      `SELECT a.* FROM local_attachments a JOIN outbox_mutations m ON a.mutation_id = m.id WHERE m.user_id = ? AND mutation_id IN (${mutationIds.map(() => '?').join(',')}) ORDER BY a.created_at, local_ref`,
      [this.owner, ...mutationIds],
    );
  }

  /** Records an uploaded file and swaps its placeholder for the storage key. */
  async markUploaded(attachment: AttachmentRow, key: string): Promise<void> {
    await this.store.transaction(async (db) => {
      const row = await db.getFirstAsync<{ body_json: string }>('SELECT body_json FROM outbox_mutations WHERE user_id = ? AND id = ?', [this.owner, attachment.mutation_id]);
      if (row) {
        await db.runAsync('UPDATE local_attachments SET uploaded_key = ? WHERE local_ref = ? AND mutation_id = ?', [key, attachment.local_ref, attachment.mutation_id]);
        const body = row.body_json.split(JSON.stringify(attachment.local_ref)).join(JSON.stringify(key));
        await db.runAsync('UPDATE outbox_mutations SET body_json = ? WHERE id = ?', [body, attachment.mutation_id]);
      }
    });
  }

  async markSyncing(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.store.write((db) =>
      db.runAsync(`UPDATE outbox_mutations SET status = 'syncing' WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [this.owner, ...ids]),
    );
  }

  /** Deletes an accepted mutation. Returns the local files it no longer needs. */
  async complete(id: string, saveResult?: (db: SqlDatabase) => Promise<void>): Promise<string[]> {
    return this.store.transaction(async (db) => {
      if (!await ownsData(db, this.userId)) return [];
      const active = await db.getFirstAsync('SELECT 1 FROM outbox_mutations WHERE user_id = ? AND id = ?', [this.owner, id]);
      if (!active) return [];
      await saveResult?.(db);
      // A refusal or rolled-back transaction must not advance the last confirmation.
      await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
        [`last-sync:${this.owner}`, String(this.now().getTime())]);
      return this.remove(db, id);
    });
  }

  private async remove(db: SqlDatabase, id: string): Promise<string[]> {
    const files = await db.getAllAsync<{ local_uri: string }>(
      'SELECT local_uri FROM local_attachments JOIN outbox_mutations ON mutation_id = id WHERE user_id = ? AND id = ?',
      [this.owner, id],
    );
    await db.runAsync('DELETE FROM outbox_mutations WHERE user_id = ? AND id = ?', [this.owner, id]);
    return files.map((file) => file.local_uri);
  }

  // Only a refused sync item can prove a remote file was never linked.
  // Restore its placeholder in the same transaction that stops replay.
  private async restoreUpload(db: SqlDatabase, id: string) {
    const row = await db.getFirstAsync<{ path: string; local_ref: string | null }>(
      `SELECT m.path, a.local_ref FROM outbox_mutations m
         LEFT JOIN local_attachments a ON a.mutation_id = m.id AND (
           (m.path = '/v1/assets' AND a.kind = 'photo'
            AND json_extract(m.body_json, '$.nameplate_photo_key') = a.uploaded_key)
           OR (m.path = '/v1/sessions/' || m.resource_id || '/events'
            AND json_extract(m.body_json, '$.kind') = a.kind
            AND json_extract(m.body_json, '$.payload.key') = a.uploaded_key))
       WHERE m.user_id = ? AND m.id = ? AND m.method = 'POST' AND m.status = 'syncing'`,
      [this.owner, id],
    );
    if (!row) return 'unconfirmed';
    if (!row.local_ref) return 'missing';
    const field = row.path === '/v1/assets' ? '$.nameplate_photo_key' : '$.payload.key';
    await db.runAsync('UPDATE outbox_mutations SET body_json = json_set(body_json, ?, ?) WHERE user_id = ? AND id = ?',
      [field, row.local_ref, this.owner, id]);
    await db.runAsync('UPDATE local_attachments SET uploaded_key = NULL WHERE mutation_id = ? AND local_ref = ?', [id, row.local_ref]);
    return 'ready';
  }

  async needsAttention(id: string, status: number, problem: Problem | null, message: string, blockFollowing = false): Promise<string[]> {
    return this.store.transaction(async db => {
      if (status === 404 && problem?.code === 'upload_not_found') {
        const file = await this.restoreUpload(db, id);
        if (file === 'missing') {
          // Older builds discarded the photo as soon as the label was read.
          status = 410;
          problem = { code: 'file_missing' };
          message = syncText.missingFile;
        } else if (file === 'unconfirmed') {
          problem = { code: 'not_found' };
          message = errorText.missing;
        }
      }
      await db.runAsync(
        `UPDATE outbox_mutations
           SET status = 'needs_attention', last_status_code = ?, last_error = ?, server_current = ?
         WHERE user_id = ? AND id = ?`,
        [status, problem?.code ? `${problem.code}: ${message}` : message, problem?.current === undefined ? null : JSON.stringify(problem.current), this.owner, id],
      );
      if (!blockFollowing) return [];
      // Before replay there is no server to mark dependants as 424.
      const skipped = await db.getAllAsync<{ id: string }>(
        `UPDATE outbox_mutations SET status = 'needs_attention', last_status_code = 424,
           last_error = ?
         WHERE user_id = ? AND status = 'pending'
           AND resource_id = (SELECT resource_id FROM outbox_mutations WHERE user_id = ? AND id = ?)
           AND seq > (SELECT seq FROM outbox_mutations WHERE user_id = ? AND id = ?)
         RETURNING id`, [`dependency_failed: ${syncText.failedDependency}`, this.owner, this.owner, id, this.owner, id],
      );
      return skipped.map(row => row.id);
    });
  }

  /** Returns mutations to the queue after a transient failure. */
  async retryLater(ids: string[], status: number | null, message: string | null): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.store.write((db) =>
      db.runAsync(
        `UPDATE outbox_mutations
           SET status = 'pending', attempts = attempts + 1, last_status_code = ?, last_error = ?
         WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
        [status, message, this.owner, ...ids],
      ),
    );
  }

  /** An interrupted send may already have committed on the server. */
  async recover(): Promise<void> {
    await this.store.write((db) => db.runAsync(
      `UPDATE outbox_mutations SET status = 'pending', attempts = attempts + 1 WHERE user_id = ? AND status = 'syncing'`,
      [this.owner],
    ));
  }

  /** A missing file can only be omitted from the exact reviewed unit.
   * Recheck the queue and the file under the same lock as the retry. */
  private async omitMissingPhoto(db: SqlDatabase, job: string, id: string, reviewed: UnitReplacement) {
    const rows = await db.getAllAsync<OutboxRow>(
      'SELECT * FROM outbox_mutations WHERE user_id = ? AND resource_id = ?', [this.owner, job],
    );
    const pair = refusedNameplate(job, rows);
    if (!pair || pair.create.id !== id || reviewed.creation !== id || pair.link.id !== reviewed.link ||
        pair.ids.report !== reviewed.report || pair.later.length !== (reviewed.report ? 1 : 0)) return false;
    const files = await db.getAllAsync<AttachmentRow>('SELECT * FROM local_attachments WHERE mutation_id = ?', [id]);
    const [file] = files;
    if (files.length > 1 || (file && (file.kind !== 'photo' || fileExists(file.local_uri) ||
        (file.uploaded_key ?? file.local_ref) !== pair.entered.nameplate_photo_key))) return false;
    if (file) await db.runAsync('DELETE FROM local_attachments WHERE mutation_id = ? AND local_ref = ?', [id, file.local_ref]);
    await db.runAsync(
      `UPDATE outbox_mutations SET body_json = json_set(body_json, '$.nameplate_photo_key', NULL)
       WHERE user_id = ? AND id = ?`, [this.owner, id],
    );
    return true;
  }

  /** Requeues a rejected mutation and the later ones that failed because of it. */
  async retry(id: string, options?: RetryOptions): Promise<boolean> {
    return this.store.transaction(async (db) => {
      if (!await ownsData(db, this.userId)) return false;
      const row = await db.getFirstAsync<OutboxRow>(
        `SELECT * FROM outbox_mutations
         WHERE user_id = ? AND id = ? AND status = 'needs_attention'`, [this.owner, id],
      );
      if (!row) return false;
      const review = refusedCheck(row);
      if (options && 'correction' in options) {
        if (!review || options.correction.reviewed !== row.body_json) return false;
        const body = correctedCheck(review, options.correction);
        if (!body || await db.getFirstAsync('SELECT 1 FROM local_attachments WHERE mutation_id = ?', [id])) return false;
        // A new request needs its own key. Keep the original queue position
        // so dependent changes cannot pass it before the transaction commits.
        const fresh = uuidv7();
        await db.runAsync(`UPDATE outbox_mutations SET id = ?, idempotency_key = ?, body_json = ?, created_at = ?
          WHERE user_id = ? AND id = ?`, [fresh, fresh, JSON.stringify(body), this.now().toISOString(), this.owner, id]);
      } else if (review || (options && !await this.omitMissingPhoto(db, row.resource_id, id, options.withoutPhoto))) return false;
      const rejected = `FROM outbox_mutations WHERE user_id = ? AND resource_id = ? AND status = 'needs_attention'`;
      const params = [this.owner, row.resource_id, row.seq];
      if (row.last_status_code === 424 && await db.getFirstAsync(`SELECT 1 ${rejected} AND seq < ?`, params)) return false;
      // Do not cross another independent refusal. Its dependents must wait for it.
      const next = await db.getFirstAsync<{ seq: number }>(
        `SELECT seq ${rejected} AND seq > ? AND last_status_code IS NOT 424 ORDER BY seq LIMIT 1`, params,
      );
      await db.runAsync(
        `UPDATE outbox_mutations
           SET status = 'pending', attempts = 0, last_status_code = NULL, last_error = NULL, server_current = NULL
         WHERE user_id = ? AND resource_id = ? AND status = 'needs_attention'
           AND seq >= ? AND (? IS NULL OR seq < ?)`,
        [...params, next?.seq ?? null, next?.seq ?? null],
      );
      return true;
    });
  }

  /** A stale confirmation must never delete a change that is already sending. */
  discard(id: string, confirmed?: UnitReplacement): Promise<string[] | null> {
    return this.store.transaction(async db => {
      if (!this.userId || !await ownsData(db, this.userId)) return null;
      const row = await db.getFirstAsync<Pick<OutboxRow, 'path' | 'resource_id'>>(
        `SELECT path, resource_id FROM outbox_mutations
         WHERE user_id = ? AND id = ? AND status = 'needs_attention'`, [this.owner, id],
      );
      if (!row) return null;
      if (confirmed || row.path === '/v1/assets' || row.path === `/v1/jobs/${row.resource_id}`) {
        const rows = await db.getAllAsync<OutboxRow>(
          'SELECT * FROM outbox_mutations WHERE user_id = ? AND resource_id = ?', [this.owner, row.resource_id],
        );
        const pair = reviewUnit(row.resource_id, rows) ?? refusedNameplate(row.resource_id, rows);
        // Never leave a retry pointing at a provisional unit that did not exist.
        if (pair && (id === pair.create.id || id === pair.link.id)) {
          if (pair.later.length || confirmed?.report || confirmed?.creation !== pair.create.id || confirmed.link !== pair.link.id) return null;
          const files = await this.remove(db, pair.create.id);
          return files.concat(await this.remove(db, pair.link.id));
        }
        if (confirmed) return null;
      }
      if (row.path === '/v1/jobs') {
        await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [siteDraftKey(this.userId, row.resource_id)]);
      }
      return this.remove(db, id);
    });
  }

  async status(): Promise<OutboxStatus> {
    const row = await this.store.first<{ pending: number; needsAttention: number; confirmed: string | null }>(
      `SELECT COUNT(CASE WHEN status <> 'needs_attention' THEN 1 END) AS pending,
              COUNT(CASE WHEN status = 'needs_attention' THEN 1 END) AS needsAttention,
              (SELECT value FROM sync_meta WHERE key = ?) AS confirmed
         FROM outbox_mutations WHERE user_id = ?`, [`last-sync:${this.owner}`, this.owner],
    );
    if (!row) throw new Error(syncText.checkFailed);
    const at = Number(row.confirmed);
    const lastSyncedAt = at > 0 && Number.isFinite(new Date(at).getTime()) ? at : null;
    return { pending: row.pending, needsAttention: row.needsAttention, lastSyncedAt };
  }
}

export function parseBody(row: Pick<OutboxRow, 'body_json'>): Record<string, unknown> {
  try {
    const value = JSON.parse(row.body_json) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
