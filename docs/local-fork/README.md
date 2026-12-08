# Local fork

Keep `main` aligned with upstream and develop local changes on `local`.
Update with `git fetch upstream`, fast-forward the mirror branch and merge
`upstream/main` into `local`; resolve conflicts and validate before deployment.
Never push changes to the upstream repository.

Local behavior: completed codex-worker CHECKPOINT and research/implementation
JSON reports render as cards with the exact source available. Other text stays
unchanged.

Provider settings, network routing and service supervision are managed outside
this repository. Do not copy session transcripts, authentication files, or
machine-specific credentials into this fork.
