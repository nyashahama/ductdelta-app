# Backend deployment

Pull requests to `rewrite` build the image, run the packaged server and worker at their pilot resource limits, and exercise the owner CLI. On a push to `main`, the Go CI job builds `ductdelta-backend:<full-commit-sha>`, runs the release smoke test and archives that image. From the successful CI run for the intended commit, download the `ductdelta-backend-<full-commit-sha>-<run-attempt>` artifact and run `docker image load --input ductdelta-backend.tar`. The archive retains the full commit tag. The server, worker and owner CLI run as UID and GID 10001. The worker embeds PDFium. The image includes CA certificates, time zones and the initial OEM catalogue.

For a local build from the checked-out commit, run

```sh
docker build -t "ductdelta-backend:$(git rev-parse HEAD)" .
```

Provision PostgreSQL 18 with pgvector, the database owned by `ductdelta_owner`, and a separate `ductdelta_app` login with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. A provisioning administrator installs pgvector. Create private tenant and backup buckets. Configure read/write credentials for the primary bucket and independent backup credentials for the backup process. Keep secrets in the deployment's secret manager. [Settings and pool sizes](../design/18-runtime.md)

Amazon RDS documents PostgreSQL 18.6 with pgvector 0.8.2 and supports point-in-time restore with automated backups. This meets the database feature requirement on paper. Verify the chosen region, extension, connection limit and latest restorable timestamp on the actual staging instance. Verify the search latency target on the installed extension version. Versions 0.8.1 and 0.8.7 support the certified shortlist. Other versions run the full-precision scan. Use a direct session-capable endpoint for the LISTEN connection. [Supported extensions](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html) · [Point-in-time recovery](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)

Run `ductdelta-admin migrate up` once with the owner DSN, then `ductdelta-admin seed-catalogue`. After upgrading a populated library to migration 86 on pgvector 0.8.1 or 0.8.7, run `ductdelta-admin backfill-search-vectors --batch 200` with the owner DSN. It commits each batch, skips locked pages and can be repeated. Search ranks missing projections from the original vectors while the backfill runs. Roll out `ductdelta-worker` and `ductdelta-server` with the runtime DSN, a shared auth-code secret and the configured providers. Run with a read-only root filesystem. Mount a private, writable scratch volume at `/tmp`. The worker can hold up to 512 MiB of verified source PDFs there, plus temporary rendering files. A tmpfs counts against the worker's memory limit. Route external HTTPS traffic to port 8080. Keep the metrics listener on the monitoring network. Set `TRUSTED_PROXY_CIDRS` to the reverse proxy network.

Run one worker at the pilot defaults. For two design-point workers set `WORKER_PROFILE=design-point` and `DB_MAX_CONNS=15` on each. [Queue capacity](../design/15-jobs.md#1-river-queues-and-worker-concurrency)

Run `just container-smoke` on a Linux Docker host with PostgreSQL 18, pgvector and setfacl to check the built executables. It starts a fresh private database, migrates it, seeds the catalogue, checks the HTTP server and waits for a queued invitation to finish in the worker. Docker gives each process one CPU and disables swap. The server gets 512 MiB of RAM and the worker gets 1 GiB. The database runs separately. The test uses a local mail sink.

Before replacing a release, keep its image ID and build the candidate under a separate tag. Run the following on the same Linux host, substituting the two locally available image references.

```sh
just rollout-drill "$PREVIOUS_IMAGE" "$CANDIDATE_IMAGE"
```

The drill signs in and creates a job with the previous release. For an expand migration it holds the last pending migration open, checks the old server can still serve the technician and confirms the candidate stays unready until the migration commits. It writes a job edit on the candidate, then starts the previous server and worker against the upgraded database. The same sign-in must work, the saved edit must replay once, and a second edit must advance the job. Both worker versions must process a new email job. Repeat the rollout and rollback through the actual staging ingress before the pilot.

Wire the staging managed database's volume-used metric to the 70% and 85% alerts.
Set up an owner-operated path to record the provider's actual usage at 90% and
post updates through recovery. Verify the pause and recovery with staging's real
signal before the pilot. [Managed database storage pressure](../design/11-operations.md#managed-database-storage-pressure)

Use `/readyz` for server readiness and `/healthz` for liveness. Send SIGTERM on replacement and allow at least `SHUTDOWN_TIMEOUT` before forced termination. During an expand-only release, rolling back the application image preserves the database. A contract migration must declare its minimum supported reader before deployment. [Deployment and recovery](../design/11-operations.md)

A backup operator exports a consistent PostgreSQL snapshot, captures `scripts/backup-counts.sql` in that snapshot using `psql -X -qAt -F $'\t'`, and passes its snapshot ID to `pg_dump -Fc --snapshot` while the exporting transaction remains open. Store the encrypted dump, manifest, UTC timestamp and object digests under immutable backup keys. Retain the database dump for 35 days and tenant objects for 30 days. Configure the separate R2 backup account's bucket lock. [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)

For a staging drill, fetch and decrypt the selected dump and download the recorded object from the backup account. `scripts/restore-drill.sh dump expected-counts.tsv recovered-object expected-sha256` creates a fresh Unix-socket database, compares all table counts and matches the recovered object to its retained upload and document or photo attachment. Put temporary files on encrypted storage. Run `just restore-drill` and `just pitr-drill` for the local rehearsals. Record the staging backup age, provider identity, restore time and service checks in the [restore log](restore-log.md).
