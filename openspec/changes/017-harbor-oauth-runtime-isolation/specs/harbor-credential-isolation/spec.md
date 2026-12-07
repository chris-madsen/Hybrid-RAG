# Harbor credential isolation

## ADDED Requirements

### Requirement: Task pods never receive Hermes OAuth

The Harbor integration SHALL keep the Hermes process and Hermes OAuth store in a trusted Runner runtime, separate from the task pod that executes model-authored commands.

#### Scenario: A task inspects its filesystem and environment

- **WHEN** a Harbor task runs in its Kubernetes workspace pod
- **THEN** the pod has no `auth.json`, OAuth token, OpenBao token, Runner process/socket mount, or provider-credential environment variable
- **AND** the task service account does not mount a Kubernetes API token
- **AND** the task namespace denies external egress.

### Requirement: OpenBao owns Harbor OAuth state

The trusted Runner SHALL authenticate to OpenBao with a narrowly bound Kubernetes identity, read Hermes OAuth from the designated KV v2 path, and persist token rotation with compare-and-set while holding the OAuth refresh Lease.

#### Scenario: Successful token refresh

- **WHEN** Hermes rotates the OAuth store during a Harbor task
- **THEN** the Runner validates and CAS-writes the updated store to OpenBao before releasing the Lease
- **AND** it removes the memory-backed local copy and revokes its short-lived OpenBao token after the trial.

#### Scenario: Concurrent refresh or uncertain persistence

- **WHEN** another Runner owns the Lease, the Lease is lost, the KV version changes, or an OpenBao operation is uncertain
- **THEN** the current trial waits within its bounded deadline or fails closed
- **AND** it never overwrites a newer token chain or reports successful persistence without OpenBao confirmation.

### Requirement: Trusted Hermes commands execute task work through Harbor's Kubernetes environment

The Runner SHALL execute Hermes in the trusted runtime and delegate terminal commands through a versioned, bounded, private IPC protocol to the exact Harbor task environment for that trial.

#### Scenario: Normal terminal command

- **WHEN** Hermes invokes the terminal backend
- **THEN** the broker executes the command in the bound task pod using Harbor's existing environment implementation
- **AND** the task pod receives only an allowlisted command environment with its own workspace paths.

#### Scenario: Invalid request or cancellation

- **WHEN** a request has a malformed schema, stale pod identity, oversized payload, invalid timeout, or disconnected client
- **THEN** the broker rejects it or cancels the in-flight task command
- **AND** it does not fall back to local Runner shell execution.

### Requirement: Harbor retains its approved model route and immutable artifacts

The trusted Hermes runtime SHALL use the configured native Hermes `openai-codex` Responses route through Bifr?st, preserve existing ACE per-send authorization and `store:false`, and bind each trial to exact image digests and chart revisions.

#### Scenario: Runtime route and artifact qualification

- **WHEN** the local Harbor Kubernetes acceptance runs
- **THEN** the provider route is the configured Bifr?st endpoint and the actual task pod/image/chart identity is checked
- **AND** stale tags, cached tags, a direct provider endpoint or an unapproved fallback cannot pass.
