# DuctDelta engineering

- Read [the design](design/README.md) before changing behaviour. It is the product
  contract: use cases in `design/02-use-cases.md`, rules in `design/07-rules.md`,
  interfaces in `design/08-interfaces.md`. Change the design in the same pull request
  when behaviour changes.
- v2 work happens on `v2/<topic>` branches merged into `rewrite`. `rewrite` merges
  into `main` only when v2 is complete. Keep pull requests small (one thing, about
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
  the safety rules in `design/07-rules.md`. Prompt or retrieval changes need a bench run
  (`just bench`, once it exists) showing no accuracy regression and 100% safety
  compliance.
- Keep the repository free of customer records, manuals, photos, credentials and private
  research material. Evals in the repo use synthetic or public material only.
- Checks before declaring work done:
  - Go changes: `just check` (gofmt, go vet, golangci-lint, go test, govulncheck).
  - Mobile changes: `just mobile-check`, and follow `apps/mobile/AGENTS.md`.
  - Database changes: the relevant integration tests against disposable clusters.
