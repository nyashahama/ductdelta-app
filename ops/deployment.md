# Backend deployment

Release builds pull the base image and refresh Debian packages in the runtime stage. A failed package-index download stops the build. To repeat the same build and exercise the packaged services locally, run `just container-smoke`. The Go build stage can reuse its cache.

To check for pending vendor updates, start a disposable copy of the release image with its own writable package lists. Set `RELEASE_IMAGE` to the commit tag to inspect a particular release.

```sh
docker run --rm --user 0 --entrypoint /bin/sh "${RELEASE_IMAGE:-ductdelta-backend:local}" \
  -ec 'apt-get -o APT::Update::Error-Mode=any update && apt-get --simulate dist-upgrade'
```

Pull requests to `main` build the image, run the packaged server and worker at their pilot resource limits, and exercise the owner CLI. On a push to `main`, the Go CI job builds `ductdelta-backend:<full-commit-sha>`, runs the release smoke test and archives that image. From the successful CI run for the intended commit, download the `ductdelta-backend-<full-commit-sha>-<run-attempt>` artifact and run `docker image load --input ductdelta-backend.tar`. The archive retains the full commit tag. The server, worker and owner CLI run as UID and GID 10001. The worker embeds PDFium. The image includes CA certificates, time zones and the initial OEM catalogue.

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

### Field work and repair review

When upgrading from migration 97 through 105, rehearse the following in
staging with a synthetic company. Keep the app's API address stable so
saved work still belongs to the same account and server.

1. Record the images and recovery point. Finish running imports, exports
   and owner commands. Drain the old servers and workers, including active
   diagnostic streams and outcome reviews. Keep phones with pending work
   signed in. Do not clear local storage to resolve a retry.
2. Use the new owner CLI to run `ductdelta-admin migrate up` and
   `ductdelta-admin migrate status`. Check that migration 105 has applied
   and nothing is pending. Migration 98 changes automated **held** labels
   to **unknown**. Lead decisions remain. Check both against the records
   from before the upgrade.
3. Start the new worker and servers. Check readiness and the running image
   on each instance. Route the test crew only to the upgraded pool. Run a
   fresh asset preview if the last one lacks the missing-serial check.
   Follow [one order](field-pilot.md) from assignment through the lead's
   inbox, follow-up, close-out and CSV. Check a technician stop on a
   separate visit. The disputed direction must stay hidden after reload.
4. Upgrade a phone with a queued report, then reconnect. Check one report
   on the original order. A report sent without a service result must
   leave that CSV field blank. Also try an unfinished draft. Confirm the
   work and parts with the technician before submitting it. Complete
   [device acceptance](mobile-acceptance.md) before admitting the crew.

**If the release fails**, leave the schema in place and keep the new
worker and owner CLI. A successful rollback drill proves sign-in, job
edits, replay and mail. The older server can still pass readiness without
honouring a disputed step or protecting a new follow-up. Keep field and
office traffic off that version. If the upgraded worker is unavailable,
pause background processing and owner operations until it is restored.
Recheck pending jobs and the order above before resuming service.

### Upgrading imports and final exports through migration 91

Finish or drain the previous release's data workers and stop any running owner
offboarding commands before migrating. Use the upgraded worker and owner CLI
for imports, exports and offboarding throughout an application rollback. An
older finalizer can start deleting objects before its database write is checked.

A new asset apply needs a fresh dry run if its last preview completed before
migration 91. A current worker restarts any partial legacy preview from row one.
An already approved apply resumes from its recorded progress and checks its
original CSV checksum.

For a tenant still offboarding at migration 90, prepare a fresh final export if
the existing one has no worker checksum. Download it, deliver it and record the
recipient's confirmation. The migration preserves earlier delivery evidence in
the owner-only receipt. A finalized receipt or a documented decline keeps its
effect. If a previous purge already removed required source objects, recover
them before generating the replacement. If the required sources cannot be
recovered, keep the case open unless the owner explicitly declines the export.
A documented decline requires its own evidence.

Wire the staging managed database's volume-used metric to the 70% and 85% alerts.
Set up an owner-operated path to record the provider's actual usage at 90% and
post updates through recovery. Verify the pause and recovery with staging's real
signal before the pilot. [Managed database storage pressure](../design/11-operations.md#managed-database-storage-pressure)

Use `/readyz` for server readiness and `/healthz` for liveness. Send SIGTERM on replacement and allow at least `SHUTDOWN_TIMEOUT` before forced termination. During an expand-only release, rolling back the application image preserves the database. A contract migration must declare its minimum supported reader before deployment. [Deployment and recovery](../design/11-operations.md)

## Original upload disposition

Before first release of migration 88, drain and stop every older worker with
primary blob credentials. Stop old invocations of `offboard-tenant` and withdraw
access to their images or credentials. Run `ductdelta-admin migrate up` with the
new image. Keep the archive-aware worker and admin image for cleanup throughout
a server-only rollback. Migration 88 is additive. Older images can read the
database, and older cleanup code can delete blobs without inspecting a receipt.
If the new cleanup image cannot run, keep blob-capable workers and offboarding
stopped until it can.

1. Provision a private destination bucket in a separate R2 account. Use direct
   account endpoints and keep the bucket under a different administrative
   credential. Apply a 35-day age lock and 35-day delete lifecycle to
   `originals/`. Keep other backup data on its documented policy. Verify the
   account IDs, policies and their precedence. In staging, write a synthetic
   original through the command below. Use the scoped archive credentials to
   confirm that an overwrite and a deletion are denied while a read succeeds.
   Record the identities, observed denial and lifecycle evidence before enabling
   destructive operations. [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
   · [R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
2. The database provisioner creates the separate login with its secret managed
   outside the repository. After migration 88, the schema owner grants only the
   archive interface.

   ```sql
   -- Database provisioner
   CREATE ROLE ductdelta_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
   -- ductdelta_owner, in the application database
   GRANT USAGE ON SCHEMA public TO ductdelta_backup;
   GRANT SELECT, UPDATE (attempted_at) ON public.source_archives TO ductdelta_backup;
   GRANT EXECUTE ON FUNCTION public.verify_source_archive(uuid,text,bytea,boolean) TO ductdelta_backup;
   ```

3. In the isolated backup process, set `ARCHIVE_DATABASE_URL` to the
   `ductdelta_backup` DSN. Set `ARCHIVE_SOURCE_ENDPOINT`, `ARCHIVE_SOURCE_BUCKET`,
   `ARCHIVE_SOURCE_ACCESS_KEY`, and `ARCHIVE_SOURCE_SECRET_KEY` to the credentials
   for object reads in the primary bucket. Set the corresponding
   `ARCHIVE_DESTINATION_*` settings to separate credentials scoped to the backup
   bucket. The destination needs read/list and conditional-create access. R2
   exposes a bucket-scoped Object Read & Write token. Its bucket lock enforces the
   retention barrier and the token must have no bucket configuration access.
   Both prefixes accept a `_REGION` setting and default to `auto`. Keep these
   settings in the archive environment only. Set `TMPDIR` to a private encrypted
   scratch volume with 201 MiB free for each concurrent operator process.
   [R2 token scope](https://developers.cloudflare.com/r2/api/tokens/)
4. Run `ductdelta-admin archive-originals --limit 20` on the backup host whenever
   originals await disposition. The exit status is nonzero if any item fails.
   Output gives the verified count and IDs for any failed requests. The next
   batch prioritizes unattempted and least recently attempted requests. Run the
   command again to retry failed items after resolving their errors. A backup
   writer only accepts a preexisting object when read-back bytes match.
5. Manual deletion removes the library entry immediately. Its River cleanup
   waits for the receipt and automatically rechecks until it can remove the
   source and pages. Offboarding checks the recorded handoff and signed upload
   expiry before queuing its originals. Run `ductdelta-admin offboard-tenant
   --tenant-id "$TENANT_ID" --confirm "$TENANT_NAME"` in the owner environment.
   If the command reports a pending archive, run the archive command separately
   and re-run the owner command. A historical attached photo with no stored digest can
   be verified by rerunning `ductdelta-admin archive-originals --limit 20
   --verify-legacy-photos`. This validates the length and decodes the supported
   image format, then records the original bytes' first observed SHA-256 in the
   upload and archive receipt.

Every purge attempt needs a verified archive generation less than 120 hours
old. A 35-day bucket lock leaves at least 30 days of retention when the attempt
starts. The database commits release evidence before a storage operation. If
a retry starts after the generation ages out, it queues a fresh copy. The
archive command uses verified primary bytes when available. If the primary
returns “not found” after an earlier purge authorization, the command can
create a new generation from the prior verified copy in the configured
archive bucket. It checks the earlier copy's original key, byte count and
SHA-256, writes a new key, then reads it back. Missing or mismatched bytes
hold cleanup until recovery. Check `requested_at`, `verified_at`, `released_at`
and `prior_destination` on the backup host to diagnose blocked work. The
receipt retains the full destination location. The provider enforces bucket
locks and lifecycle. Verify both on the live account.

### Database snapshots and restore

A backup operator exports a consistent PostgreSQL snapshot, captures `scripts/backup-counts.sql` in that snapshot using `psql -X -qAt -F $'\t'`, and passes its snapshot ID to `pg_dump -Fc --snapshot` while the exporting transaction remains open. Store the encrypted dump, manifest, UTC timestamp and object digests under immutable backup keys. Retain the database dump for 35 days and use the disposition policy above for the original backup prefix. [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)

For a staging drill, fetch and decrypt the selected dump. With a separate
recovery reader, list the prefix `originals/<source_key>/<hex_sha256>/` using the
same-tenant upload key and lowercase SHA-256 from the restored snapshot. The
prefix includes the canonical `t/<tenant-id>/uploads/<id>` key. Its object names
end in the UTC archive request timestamp and generation UUID. Match both the
byte count and a SHA-256 computed over the downloaded original against the
snapshot. The object also records the digest in its `sha256` metadata. A snapshot
from before the first digest was observed for a legacy photo cannot prove that
photo's historical digest. Use a digest-bearing snapshot or another original
for that drill. `scripts/restore-drill.sh dump expected-counts.tsv recovered-object expected-sha256` creates a fresh Unix-socket database, compares all table counts and matches the recovered object to its retained upload and document or photo attachment. Put temporary files on encrypted storage. Run `just restore-drill` and `just pitr-drill` for the local rehearsals. Record the staging backup age, provider identity, restore time and service checks in the [restore log](restore-log.md).

## Fly.io

The root `fly.toml` uses the Dockerfile's `fly` target. The default Docker
build still packages only the Go backend. Deploy from the repository root.
The free organization has room for two DuctDelta Machines in London.

| Machine | Responsibilities |
| --- | --- |
| ductdelta-site | Caddy listens on 8080 behind Fly TLS. It sends api.ductdelta.com to Go on loopback port 8081 and the public site to Node on 8082. The River worker shares this Machine. |
| ductdelta-db | PostgreSQL 18 with pgvector on the encrypted pgdata volume. No public ports. |

The web processes and worker restart together. A release can interrupt both
hosts. The services share a filesystem, memory and CPU budget. This deployment
has no standby, independent worker scaling or point-in-time recovery.
Keep volume snapshots enabled and verify a separate restore before relying
on this environment for customer records.

### Provision and release

1. For a **new** database only, create an encrypted pgdata volume in London,
   set a generated POSTGRES_PASSWORD on ductdelta-db and deploy with
   `fly deploy -c ops/fly-db.toml --ha=false`. Provision the owner, runtime
   login, database and vector extension as described above. Use separate
   passwords. Keep the owner DSN out of the web app.
2. Use `fly proxy 15483:5432 -a ductdelta-db` for operator access. Set
   DATABASE_OWNER_URL in the operator environment for the forwarded port.
   Run `ductdelta-admin migrate up`, `ductdelta-admin migrate status` and
   `ductdelta-admin seed-catalogue` from the release checkout. Stop the
   tunnel when done.
3. Set DATABASE_URL for ductdelta_app at ductdelta-db.internal:5432,
   AUTH_CODE_SECRET and the [three site mail settings](../apps/site/README.md#email)
   via Fly Secrets on ductdelta-site. The launcher reuses the Resend key and
   sender for the worker. Configure BLOB_* and model provider secrets
   separately. Use the private network only for the database.
4. Check `fly certs setup` for each hostname. Keep www redirecting to the
   apex and preserve mail records. Record the previous image and config
   with `fly status` and `fly config show` before each deployment.
5. Run `just site-check`, `fly config validate` and
   `fly deploy --remote-only --build-target fly --ha=false`. Check
   `fly checks list`, `just site-privacy-check` and
   `curl -fsS https://api.ductdelta.com/readyz`. Verify the sign-in page
   and check worker logs for River startup. Health checks do not prove
   provider access or email delivery.
6. For an application rollback, use the prior compatible shared image and
   matching config with `fly deploy --image IMAGE --ha=false`. Follow the
   migration restrictions above. Do not replace the database volume.

### Automatic releases from main

Pushes to main must pass Go, site, schema and OpenAPI checks. The serialized
deploy job skips superseded commits and builds the shared image tagged with
the full commit SHA. It rejects edits or removals of SQL shipped in the live
image. Use another migration to correct an existing one.

For an automatic expansion, add a new numbered file such as
`internal/store/migrations/00106_example.sql`. Its first line must be
`-- ductdelta: expand`, before `-- +goose Up`. Regenerate the schema.
Reviewers must check that the old server and worker can still read and write
during rollout and rollback. The marker records that decision. The checks
for common destructive SQL cannot prove compatibility. Coordinate contract
changes, nontransactional SQL, large backfills and River upgrades separately.

The candidate's admin CLI checks status over a private Fly proxy. A current
database needs no writes. For pending expansions the job waits up to 15
minutes for a new completed snapshot of the attached pgdata volume, runs
`migrate up` with a 5-second lock timeout and 120-second statement timeout,
then verifies all versions. Any failure stops rollout. Fly health checks,
the public privacy notice and API readiness must pass after deployment.

On failure, check status and the run log before retrying the current main CI
run. Earlier migrations can stay committed if a later migration fails.
Fix forward. For application rollback revert code while retaining the SQL
history. Never run down or restore a snapshot as an automatic rollback.

The GitHub environment `fly-production` allows only main. Protect changes to
release code as privileged. Only the migration step receives DB_OWNER_PASSWORD
and FLY_DB_TOKEN. The token can manage ductdelta-db. The web app keeps its
runtime role. Rotate the environment password with the database owner password.
Rotate both app tokens before their one-year expiry.

```sh
set -o pipefail
flyctl tokens create deploy --app ductdelta-site --expiry 8760h --name 'GitHub Actions ductdelta-app main' |
  gh secret set FLY_API_TOKEN --env fly-production
flyctl tokens create deploy --app ductdelta-db --expiry 8760h --name 'GitHub Actions DuctDelta migrations' |
  gh secret set FLY_DB_TOKEN --env fly-production
```
