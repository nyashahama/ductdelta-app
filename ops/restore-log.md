# Restore drills

| Date (UTC) | Source | Dump age at restore | Restore and service checks | Counts | Object | Result |
|---|---|---|---|---|---|---|
| 2026-12-08 | Disposable PostgreSQL 18.6 synthetic fixture | 2.344 s | 534 ms | All 36 public and River tables matched | Local immutable copy matched SHA-256 | Local drill passed |

The restored runtime role signed in with an email code, read a tenant manual page and opened a new diagnostic session. The object digest was `986f68212255a09f31072e9cea7e788956f8409cfa991773bb8ba22338398022`. Reproduce with `just restore-drill` and the PostgreSQL settings in the README.

The pilot drill needs a recent offsite dump, its snapshot counts and an object from the separate backup account. The quarterly PITR drill needs a managed database with continuous archiving. Record each result here when observed. [Recovery procedure](../design/11-operations.md)
