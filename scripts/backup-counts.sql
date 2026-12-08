-- Use the same exported repeatable-read snapshot as pg_dump --snapshot.
SELECT format('SELECT %L, count(*) FROM %I.%I',schemaname||'.'||tablename,schemaname,tablename)
FROM pg_tables WHERE schemaname IN ('public','river') ORDER BY schemaname,tablename
\gexec
