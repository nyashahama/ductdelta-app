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
    WHERE instr(d.key, ':') > 0 OR d.key = 'new-job' OR NOT EXISTS (
      SELECT 1 FROM outbox_mutations AS m
       WHERE m.user_id = ? AND m.resource_id = d.key
         AND m.method = 'POST' AND m.path = '/v1/sessions/' || d.key || '/events'
         AND CASE WHEN json_valid(m.body_json) THEN
               json_extract(m.body_json, '$.kind') IN ('reading', 'skip')
               AND json_extract(m.body_json, '$.payload.for_card_seq') = json_extract(d.body, '$.cardSeq')
             END
    )`;
  return { sql, params: [prefix, prefix + '*', workOwner(userId)] };
}
