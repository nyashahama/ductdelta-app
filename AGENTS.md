# DuctDelta engineering

- Start with the [active contracts](design/README.md#active-contracts).
  Update affected contracts in the same pull request as the implementation.
  Consult background chapters for context and update them when the change
  invalidates a documented decision or procedure.
- Branch from `main` as `v2/<topic>` and open a pull request back to `main`.
  Keep pull requests small (one thing, about
  400 changed lines excluding generated code) and commit each coherent increment
  with a plain, meaningful message.
- Go: follow [Effective Go](https://go.dev/doc/effective_go) and the
  [Google Go Style Guide](https://google.github.io/styleguide/go/). Use the toolchain
  pinned in `go.mod`. Give distinct domain values distinct types (IDs, quantities with
  units). Respect the package dependency rules in `design/repo-layout.md`: `domain`
  does no I/O, only `store` runs SQL, only `llm` and `providers` call outside services.
- Use PostgreSQL 18 for all records. Exercise database behaviour against disposable
  Unix-socket-only clusters (`internal/testkit`) with synthetic data and non-owner
  runtime roles. Never point tests at another database.
- Start behaviour changes with a failing test. Verify the entry point, authorization,
  tenant isolation, retry and recovery boundaries the change affects. Add dependencies
  only for a concrete capability.
- The model's output is never trusted unchecked: step cards pass domain validation and
  the safety rules in `design/07-rules.md`. Run `just bench` for every prompt or
  retrieval change. Require no accuracy regression and 100% safety compliance.
- Keep the repository free of customer records, manuals, photos, credentials and private
  research material. Evals in the repo use synthetic or public material only.
- Checks before declaring work done:
  - Go changes: `just check` (gofmt, go vet, golangci-lint, go test, govulncheck).
  - Native changes: `just native-check`.
  - Database changes: the relevant integration tests against disposable clusters.
