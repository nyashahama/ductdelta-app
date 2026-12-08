# Restore drills

| Date (UTC) | Source | Dump age at restore | Restore and service checks | Counts | Object | Result |
|---|---|---|---|---|---|---|
| 2026-12-08 | Disposable PostgreSQL 18.6 synthetic fixture | 2.344 s | 534 ms | 36 tables matched | Local file digest matched | Passed |
| 2026-12-08 | PostgreSQL 18.6 exported snapshot during concurrent writes | 10.931 s | 818 ms | 38 tables matched | Deleted primary PDF recovered from a second local S3 bucket | Passed |
| 2026-12-08 | Four-argument command with a separately generated PostgreSQL 18.6 fixture | Fresh synthetic dump | 821 ms | 41 tables matched | Supplied local PDF digest matched | Passed |
| 2026-12-08 | Integrated backend, PostgreSQL 18.6 exported snapshot and two local S3 buckets | 3.063 s | 381 ms | 41 tables matched | Deleted primary PDF restored and hash verified | Passed |
| 2026-12-08 | Integrated backend, three fixture files and their supplied object digest | Fresh synthetic dump | 287 ms | 41 tables matched | Supplied PDF hash verified | Passed |
| 2026-12-08 | Release source `dc521af`, exported snapshot and two local S3 buckets | 1.589 s | 140 ms | 41 tables matched | Deleted primary PDF restored and hash verified | Passed |
| 2026-12-08 | Release source `dc521af`, three fixture files and their supplied object digest | Fresh synthetic dump | 153 ms | 41 tables matched | Supplied PDF hash verified | Passed |
| 2026-12-08 | After migration 82, exported snapshot and two local S3 buckets | 1.812 s | 205 ms | 42 tables matched | Deleted primary PDF restored and hash verified | Passed |
| 2026-12-08 | After migration 82, three fixture files and their supplied object digest | Fresh synthetic dump | 180 ms | 42 tables matched | Supplied PDF hash verified | Passed |
| 2026-12-08 | Release `4d7c373`, migration 84, exported snapshot and two local S3 buckets | 6.835 s | 699 ms | 42 tables matched | Deleted primary PDF restored and hash verified | Passed |
| 2026-12-08 | Release `4d7c373`, migration 84, operator file arguments | Fresh synthetic dump | 1.015 s | 42 tables matched | Supplied PDF hash verified | Passed |

The restored runtime role signed in with an email code, read a tenant manual page and opened a new diagnostic session. The database dump and the expected counts shared an exported snapshot. A separate transaction committed a new tenant after that snapshot. The restored database contained exactly the expected rows.

The second drill used two local Moto buckets. The backup key rejected an attempted conditional replacement with HTTP 412. After deletion, the primary key returned HTTP 404. The recovered PDF matched the SHA-256 in the restored document and upload rows, `3155e404fdd78db8b3f14ee685fed5f1178de5927799c4d5f58050d0f738c2a4`.

The integrated exercises took 3.325 s with local S3 and 1.159 s with the file-argument workflow, including object work. Both restored sign-in, manual viewing and a new diagnosis. The same exercises on `dc521af` took 1.664 s and 559 ms respectively. After adding the database storage signal in migration 82, the two exercises took 1.941 s and 612 ms. On release `4d7c373`, the local S3 exercise took 7.131 s end to end and the supplied-file exercise took 2.546 s. Both included the three service checks. These measurements are for the small synthetic database.

Run `just restore-drill` for the local-file exercise. With uv and Moto 5.2.7 cached, run `DUCTDELTA_RESTORE_MOTO=1 just restore-drill` for the local S3 exercise.

The four-argument drill also ran its PostgreSQL socket under a temporary directory containing a space and a literal `+`. All 42 table counts and the PDF digest matched. Sign-in, manual viewing and session creation passed. Database restore and service checks took 229 ms in that run.

The four-argument drill rejected a wrong object hash and mismatched counts
before the service checks. Reproduce it with a disposable PostgreSQL 18 environment.

```sh
DUCTDELTA_REQUIRE_POSTGRES=1 GOMAXPROCS=2 GOFLAGS=-p=1 \
  go test -tags smoke ./internal/store -run '^TestRestoreFileArguments$' -v -count=1
```

The pilot drill needs a recent offsite dump, its snapshot counts and an object from the separate backup account. The quarterly PITR drill needs a managed database with continuous archiving. Record each result here when observed. [Recovery procedure](../design/11-operations.md)
