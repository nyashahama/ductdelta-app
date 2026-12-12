import { draftPrefix, workOwner } from './workOwner';

/** A reading stays recoverable until its receipt. While the answer or skip
 * is in the outbox, only that change should be counted and reviewed. */
export function unfinishedDrafts(userId: string) {
  const prefix = draftPrefix(userId);
  const sql = `
    SELECT key, body FROM (
      SELECT substr(key, length(?) + 1) AS key,
             CASE WHEN json_valid(value) THEN value END AS body
        FROM sync_meta WHERE key GLOB ?
    ) AS d
    WHERE NOT EXISTS (
      SELECT 1 FROM outbox_mutations AS m
       WHERE m.user_id = ? AND m.method = 'POST'
         AND m.path = '/v1/sessions/' || m.resource_id || '/events'
         AND d.key IN (m.resource_id, 'reading:' || json_extract(d.body, '$.cardSeq') || ':' || m.resource_id)
         AND CASE WHEN json_valid(m.body_json) THEN
               json_extract(m.body_json, '$.kind') IN ('reading', 'skip')
               AND json_extract(m.body_json, '$.payload.for_card_seq') = json_extract(d.body, '$.cardSeq')
             END
    )`;
  return { sql, params: [prefix, prefix + '*', workOwner(userId)] };
}
