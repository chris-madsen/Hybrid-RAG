# pnpm worktree qualification

Status: candidate toolchain integration, not an npm migration or release certification.

The pinned Nix input provides pnpm 11.27.0. Use the existing npm lock as the migration input and the upstream [pnpm import](https://pnpm.io/cli/import) and [worktree guidance](https://pnpm.io/git-worktrees). No hand-authored lockfile or new resolver is used. The existing npm pipeline, Dockerfile, provenance, dependency and security gates remain authoritative.

```sh
nix develop
pnpm --version
bash scripts/qualify-pnpm-worktrees.sh /tmp/ace-pnpm-qualification
```

The script uses two disposable, registered Git worktrees with one content-addressable store, separate node_modules and build outputs. It imports the npm lock, performs a frozen first install, then a frozen offline second install. It checks direct dependency versions including the TypeScript alias, typechecks both trees, and runs a bounded lint/build/test set. It produces a candidate lockfile artifact only after those checks pass. This does not yet prove transitive graph parity, physical storage savings, production OCI behavior, runtime provenance, or compatibility with all current checks.

Global Virtual Store is deliberately disabled in this candidate. Enable it only in a separate experiment after the isolated linker works, verify ESM/TypeScript and native package resolution, and account for its shared mutable trust boundary. Do not mount or symlink a single writable node_modules directory into independent agents. pnpm's auto import method may use reflinks, hardlinks or copies depending on the filesystem; a shared store is a trusted-operator optimization, not hostile-agent isolation.

Migration acceptance: review the generated lock against package-lock.json, including transitive versions, integrity, override and optional platform dependencies; convert the current build, CI, security, provenance and OCI packaging contracts together; freeze a single supported lockfile; measure physical disk usage and warm install time with the actual filesystem. Do not discard the current lock or activate pnpm for ongoing agent jobs until these gates pass.
