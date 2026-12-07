# Evals

Benchmark cases for the diagnostic brain (see [design/brain.md](../design/brain.md) §6).

- `cases/` — one YAML file per case. Synthetic or public material only.
- `library/` — synthetic or public manuals the cases refer to.
- `results/` — run output; gitignored.

Real customer cases live in private storage and run with `just bench --cases <path>`.
