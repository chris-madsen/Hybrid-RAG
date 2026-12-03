# pnpm worktree qualification

Status: candidate toolchain integration, not an npm migration or release certification.

The previous locked nixpkgs pnpm 11.27.0 is affected by [GHSA-vhr2-359g-qgjm](https://github.com/pnpm/pnpm/security/advisories/GHSA-vhr2-359g-qgjm), [GHSA-8phr-vrxr-cgqc](https://github.com/pnpm/pnpm/security/advisories/GHSA-8phr-vrxr-cgqc). The standalone binary also had a separate [TLS advisory](https://github.com/pnpm/pnpm/security/advisories/GHSA-w8f5-6m3h-r453). The candidate overrides the version and fixed-output hash in the standard locked nixpkgs pnpm recipe, using the official 11.29.0 npm registry tarball. Its SHA-512 registry integrity and SHA-256 digest were verified against downloaded bytes in qualification job 144217535283; no change to the existing nixpkgs input. Version verification is an install check; no claim that all future advisories are covered.

The committed candidate pnpm-lock.yaml is the exact native [pnpm import](https://pnpm.io/cli/import) result from successful [qualification job 144228937981](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47099421598/job/144228937981), artifact 15715112045. Both project and global mode produced byte-identical locks (SHA-256 7fdba6037252900bc9b6033360fe158efcc7efcdbd64a149d1300ea464be81d7); the Git blob was independently verified from the downloaded artifact. Qualification now uses frozen committed bytes only; dependency changes require an explicit lock update. No hand-authored lockfile or new resolver. The current npm pipeline, Dockerfile, security and provenance contracts remain authoritative.

```sh
nix develop
output="$(mktemp -d)"
bash scripts/qualify-pnpm-worktrees.sh "$output/project" project
bash scripts/qualify-pnpm-worktrees.sh "$output/global" global "$output/project/pnpm-lock.yaml"
```

The Linux qualification uses exact committed source identity, two disposable registered worktrees per mode, an isolated store, frozen first install, and frozen offline second install. It verifies direct versions, including the TypeScript alias; reports installed package version inventory differences from the npm lock and rejects newly introduced versions. Missing optional identities are accepted only if explicitly optional in the original npm lock and are recorded separately. Missing required identities and new versions fail the gate. This still does not establish edge/integrity or full platform parity. The report measures shared file inodes, not inferred filesystem extent savings. Distinct inodes may be CoW clones or copies; full disk accounting remains unmeasured.

The first strengthened qualification found three new LSP identities from the registry metadata for typescript-language-server 6.1.0. The exact upstream tagged manifest places these libraries in devDependencies; the existing npm lock has no runtime edges for this bundled package. The candidate uses only two version-scoped removal overrides and verifies the published tarball against the npm lock SHA-512 before checking that neither edge is declared in dependencies, optionalDependencies or peerDependencies. If this evidence differs, the candidate fails and the override must be removed rather than silently dropping a required package. Both worktrees must start the packaged LSP executable. The graph-wide required and introduced identity checks remain unchanged. No completed migration is claimed.

Project-local virtual stores remain the default candidate. The experimental global mode sets the canonical v11.23+ `virtualStoreType: global` only in disposable copies, reuses the project-mode candidate lock, and verifies that matching dependencies resolve to the same actual shared package paths. No operator store or global shell configuration is modified. Both modes are trusted-operator optimizations, not hostile-agent isolation; hardlinks and global writable package directories can propagate modifications across worktrees. Never share a writable node_modules wholesale or run unknown package builds in the shared store.

The bounded compile/typecheck/lint/test checks intentionally do not invoke the current npm-lock-based runtime provenance generator: a pnpm candidate must not emit an apparently certified npm build. The committed candidate lock and evidence are retained even on failure; only an explicit result file indicates the smoke checks completed. That result never certifies migration.

Migration acceptance still requires full transitive edge and integrity review, optional platform coverage, the existing security/dependency and provenance gates, CI/OCI packaging conversion, one authoritative frozen lockfile, and actual host measurements. No package-manager switch for active agents, automatic global activation, or npm lock removal in this PR.
