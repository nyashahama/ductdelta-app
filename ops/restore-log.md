# Restore drills

| Date (UTC) | Source | Dump age at restore | Restore and service checks | Counts | Object | Result |
|---|---|---|---|---|---|---|
| 2026-12-08 | Disposable PostgreSQL 18.6 synthetic fixture | 2.344 s | 534 ms | 36 tables matched | Local file digest matched | Passed |
| 2026-12-08 | PostgreSQL 18.6 exported snapshot during concurrent writes | 10.931 s | 818 ms | 38 tables matched | Deleted primary PDF recovered from a second local S3 bucket | Passed |

The restored runtime role signed in with an email code, read a tenant manual page and opened a new diagnostic session. The database dump and the expected counts shared an exported snapshot. A separate transaction committed a new tenant after that snapshot. The restored database contained exactly the expected rows.

The second drill used two local Moto buckets. The backup key rejected an attempted conditional replacement with HTTP 412. After deletion, the primary key returned HTTP 404. The recovered PDF matched the SHA-256 in the restored document and upload rows, `3155e404fdd78db8b3f14ee685fed5f1178de5927799c4d5f58050d0f738c2a4`.

Run `just restore-drill` for the local-file exercise. With uv and Moto 5.2.7 cached, run `DUCTDELTA_RESTORE_MOTO=1 just restore-drill` for the local S3 exercise.

The pilot drill needs a recent offsite dump, its snapshot counts and an object from the separate backup account. The quarterly PITR drill needs a managed database with continuous archiving. Record each result here when observed. [Recovery procedure](../design/11-operations.md)
