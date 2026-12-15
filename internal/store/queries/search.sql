-- name: SiblingSearchModels :many
SELECT id FROM equipment_models WHERE manufacturer_id=(SELECT manufacturer_id FROM equipment_models WHERE id=sqlc.arg(model)::uuid) AND id<>sqlc.arg(model)::uuid;

-- name: MatchFaultCodes :many
SELECT f.id,f.code,f.meaning,f.probable_causes,p.id AS page_id,p.number,d.id AS document_id,d.title
FROM fault_codes f JOIN pages p ON p.id=f.page_id JOIN documents d ON d.id=p.document_id
WHERE (upper(f.code)=upper(sqlc.arg(literal)::text) OR upper(f.code)=ANY(sqlc.arg(tokens)::text[]))
  AND p.status='done' AND d.status<>'failed' AND (sqlc.narg(models)::uuid[] IS NULL OR EXISTS (
    SELECT 1 FROM document_models m WHERE m.document_id=p.document_id AND m.equipment_model_id=ANY(sqlc.narg(models)::uuid[])
  )) AND (sqlc.narg(kinds)::text[] IS NULL OR p.kind=ANY(sqlc.narg(kinds)::text[]))
ORDER BY (upper(f.code)=upper(sqlc.arg(literal)::text)) DESC,f.code,d.title,p.number,f.id LIMIT 10;

-- name: MatchParts :many
SELECT f.id,f.part_number,f.description,p.id AS page_id,p.number,d.id AS document_id,d.title
FROM parts f JOIN pages p ON p.id=f.page_id JOIN documents d ON d.id=p.document_id
WHERE (upper(f.part_number)=upper(sqlc.arg(literal)::text) OR upper(f.part_number)=ANY(sqlc.arg(tokens)::text[]))
  AND p.status='done' AND d.status<>'failed' AND (sqlc.narg(models)::uuid[] IS NULL OR EXISTS (
    SELECT 1 FROM document_models m WHERE m.document_id=p.document_id AND m.equipment_model_id=ANY(sqlc.narg(models)::uuid[])
  )) AND (sqlc.narg(kinds)::text[] IS NULL OR p.kind=ANY(sqlc.narg(kinds)::text[]))
ORDER BY (upper(f.part_number)=upper(sqlc.arg(literal)::text)) DESC,f.part_number,d.title,p.number,f.id LIMIT 10;

-- name: RankSearchPages :many
-- A generic prepared plan must parse text and the vector once, outside the page scans.
WITH input AS MATERIALIZED (
  SELECT websearch_to_tsquery('english',sqlc.arg(query)::text) AS terms,
    sqlc.narg(embedding_text)::text::vector AS vector
), eligible AS NOT MATERIALIZED (
  SELECT p.id,p.embedding,p.tsv FROM pages p JOIN documents d ON d.id=p.document_id
  WHERE p.status='done' AND d.status<>'failed' AND (sqlc.narg(models)::uuid[] IS NULL OR EXISTS (
    SELECT 1 FROM document_models m WHERE m.document_id=p.document_id AND m.equipment_model_id=ANY(sqlc.narg(models)::uuid[])
  )) AND (sqlc.narg(kinds)::text[] IS NULL OR p.kind=ANY(sqlc.narg(kinds)::text[]))
), keywords AS (
  SELECT id, ts_rank_cd(tsv,(SELECT terms FROM input)) AS relevance FROM eligible
  WHERE tsv @@ (SELECT terms FROM input)
  ORDER BY relevance DESC,id LIMIT 30
), coarse AS MATERIALIZED (
  SELECT e.id,e.embedding, v.coarse <=> (SELECT search_halfvector(vector) FROM input) AS distance
  FROM eligible e LEFT JOIN page_search_vectors v ON v.tenant_id=(SELECT current_tenant()) AND v.page_id=e.id
  WHERE e.embedding IS NOT NULL AND (SELECT vector FROM input) IS NOT NULL
), seed AS (
  SELECT embedding FROM coarse WHERE distance IS NOT NULL ORDER BY distance,id LIMIT 30
), bounds AS (
  SELECT count(*) AS seeded, max(embedding <=> (SELECT vector FROM input)) AS exact FROM seed
), cutoff AS (
  -- Thirty real distances give an upper bound on the true 30th result.
  -- Convert it to a half-precision bound using both direction and kernel errors.
  SELECT CASE WHEN seeded=30 AND exact BETWEEN 0 AND 2 THEN least(
    exact + 0.002,
    0.000252 + 0.5 * power(sqrt(2 * (exact + 0.000252)) + 0.000984, 2)
  ) ELSE 'Infinity'::float8 END AS distance FROM bounds
), nearest AS MATERIALIZED (
  SELECT c.id,(c.embedding <=> (SELECT vector FROM input)) + 0.0 AS distance
  FROM coarse c WHERE c.distance IS NULL OR c.distance <= (SELECT distance FROM cutoff)
  ORDER BY distance,c.id LIMIT 30
), ranks AS (
  SELECT id,row_number() OVER(ORDER BY relevance DESC,id) AS rank FROM keywords
  UNION ALL
  SELECT id,row_number() OVER(ORDER BY distance,id) AS rank FROM nearest
), fused AS (
  SELECT id, sum(1.0::float8/(60+rank))::float8 AS score FROM ranks GROUP BY id
  ORDER BY score DESC,id LIMIT 20
)
SELECT p.id,p.document_id,d.title,p.number,coalesce(p.kind,'other')::text AS kind,
  coalesce(nullif(ts_headline('english',p.text,(SELECT terms FROM input),'MaxWords=35,MinWords=15,StartSel="",StopSel=""'),''),left(p.text,220),'')::text AS snippet,
  fused.score::float8 AS score
FROM fused JOIN pages p ON p.id=fused.id JOIN documents d ON d.id=p.document_id
ORDER BY fused.score DESC,p.id;
