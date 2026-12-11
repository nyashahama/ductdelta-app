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
| 2026-12-08 | Release `a37fa09`, two local S3 buckets | 3.965 s | 216 ms | 42 tables matched | Recovered deleted PDF matched stored digest | Passed |
| 2026-12-08 | Release `a37fa09`, operator file arguments | Fresh synthetic dump | 1.233 s | 42 tables matched | Retained upload and attachment matched | Passed |
| 2026-12-08 | Release `1ef2cf4`, two local S3 buckets | 25.620 s | 1.833 s | 42 tables matched | Deleted PDF restored and hash verified | Passed |
| 2026-12-08 | Release `1ef2cf4`, operator file arguments | Fresh synthetic dump | 2.877 s | 42 tables matched | Retained upload and attachment matched | Passed |
| 2026-12-08 | Release `7b984f1`, two local S3 buckets | 6.289 s | 811 ms | 43 tables matched | Deleted primary PDF recovered with its original SHA-256 | Passed |
| 2026-12-08 | Release `63055c3`, migration 86, pgvector 0.8.7 and two local S3 buckets | 7.875 s | 335 ms | 43 tables matched | Deleted primary PDF recovered with its original SHA-256 | Passed |
| 2026-12-08 | Migration 88, release archive command and River deletion worker, three independent local S3 processes | 611 ms | 229 ms | 44 tables matched | Recovered the deleted PDF after the primary stopped | Passed |
| 2026-12-08 | Migration 88, operator file arguments | Fresh synthetic dump | 366 ms | 44 tables matched | Supplied file matched its retained upload and attachment | Passed |
| 2026-12-08 | Migration 89, archive operator and River deletion worker, three independent local S3 processes | 707 ms | 278 ms | 45 tables matched | Recovered the deleted PDF after the primary stopped | Passed |
| 2026-12-08 | Migration 89, operator file arguments | Fresh synthetic dump | 469 ms | 45 tables matched | Supplied file matched its retained upload and attachment | Passed |
| 2026-12-08 | Migration 91, archive operator and River deletion worker, three independent local S3 processes | 2.140 s | 825 ms | 46 tables matched | Recovered the deleted PDF after the primary stopped | Passed |
| 2026-12-08 | Migration 91, operator file arguments | Fresh synthetic dump | 641 ms | 46 tables matched | Supplied file matched its recorded upload and attachment | Passed |
| 2026-12-09 | `87bdcd8`, PostgreSQL 18.7, archive operator and local S3 stores | 2.070 s | 754 ms | 46 tables matched | Restored the original PDF after primary shutdown and verified its SHA-256 | Passed |

On `87bdcd8`, restoring the archived object and database took 16.317 s end to
end. Sign-in, manual viewing and session creation passed.

The migration-91 archive exercise took 11.336 s end to end. The supplied-file
exercise took 1.850 s. Both included the import preview table and exercised
sign-in, manual viewing and session creation.

The migration-89 archive exercise took 5.166 s end to end. The separate supplied-file drill took 1.169 s. Both reconciled the session prompt snapshot table and exercised sign-in, manual viewing and session creation.

At migration 88 the database snapshot preceded the request to delete the manual. The archive command rejected a same-size change to the PDF, then copied and read back the correct bytes. A repeat found zero outstanding requests. The release worker completed the River job and recorded the primary deletion. The recovery reader took its key, byte count and SHA-256 from the freshly restored database. With the primary process stopped, an incorrect key or digest returned no object. The correct values recovered the PDF into a third local store. The restored database preserved the backup role's restricted grants. Sign-in, manual viewing and a new diagnostic session passed. The object and database exercise took 4.810 s. The separately supplied file exercise took 1.005 s. These runs used local S3 processes. Provider account separation and retention enforcement remain staging checks. [Restore drill](../internal/store/restore_test.go) · [Object recovery](../scripts/restore-object.py)

The migration-85 local-file drill on `89b1b95` reconciled all 43 tables and recovered the deleted manual with its original SHA-256. The exported snapshot was 1.055 s old. Database restore and service checks took 352 ms. The separate point-in-time drill retained the first job edit, excluded the later edit and deduplicated the retry. Recovery and service checks took 289 ms.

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

The operator-file drill now also verifies the recovered bytes against a retained upload and its same-tenant document or photo attachment, using the original snapshot before migrations. A matching file digest alone previously let an unrelated object pass. A manual and all three photo attachment paths passed. Unrelated, post-snapshot, purged, unreferenced and unattached objects each failed before sign-in. A separate drill restored a migration 40 backup, reconciled all 27 of its tables and its manual, and exercised the service after upgrading.

## Point-in-time recovery

On 2026-12-08, PostgreSQL 18.6 took a physical base backup at job version 1. The runtime user committed version 2, the database supplied the recovery timestamp, and the same user committed version 3. Both writes and their receipts were present on the primary. After its removal, a fresh server verified the backup and replayed archived WAL to the requested time. It returned version 2 and only its receipt. Retrying version 2 reproduced the original success. The recovered service accepted sign-in, displayed a manual and opened a new session.

Three consecutive runs with unrelated PostgreSQL service, host address and port settings took 141, 138 and 137 ms from backup verification through those service checks. Restoring only the original logical snapshot returned version 1. Replaying to the end of the archive returned version 3. The same acceptance assertion rejected both controls. A separate run placed the database under a temporary path containing a space and a literal plus. [PostgreSQL recovery test](../internal/store/restore_pitr_test.go)

```sh
just pitr-drill
```

On `a37fa09` the point-in-time restore and service checks took 155 ms. The separate operator-file drill also matched a PNG that the application had verified and attached without a client checksum.

On `1ef2cf4`, recovery to 12:28:01.521893 UTC and the three service checks took 966 ms. The earlier edit and its receipt survived, replay deduplicated the request, and the later edit was absent. This drill and both logical restores ran while PostgreSQL built a separate 750,000-page search index on the same workstation.

On `7b984f1`, recovery to 14:50:32.347843 UTC and the service checks took 362 ms. The recovered database retained the first edit, excluded the later edit and deduplicated the retry. The separate logical restore and two-bucket object exercise took 6.711 s end to end.

On `63055c3`, recovery to 16:29:20.965058 UTC and the three service checks took 502 ms. The first edit and its receipt survived, replay deduplicated the request, and the later edit was absent. The logical restore and two-bucket object exercise took 8.028 s end to end.

The local drill forces a WAL switch. The pilot needs its actual archive lag, timed managed restore and recovery from a recent offsite dump and object under the separate backup account. Record those measurements here. [Recovery procedure](../design/11-operations.md)

At migration 88, recovery to 21:53:16.393472 UTC took 212 ms through the service checks. The first edit and receipt survived, replay deduplicated the request and the later edit was absent.

At migration 89, recovery to 22:24:07.723938 UTC took 212 ms through the service checks. The first edit and its receipt survived, replay deduplicated the request, and the later edit was absent.

At migration 91, recovery to 22:59:35.123463 UTC took 333 ms through sign-in,
manual viewing and session creation. The recovered database kept the first edit
and its receipt, excluded the later edit and deduplicated the replay.

On 9 December 2026, `87bdcd8` recovered to 15:11:25.137836 UTC. Physical
recovery and the three service checks took 495 ms. The selected edit survived,
the later edit was absent and replay returned the original receipt.
