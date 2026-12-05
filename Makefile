SHELL := bash
.DEFAULT_GOAL := help
ACE_IMAGE_TAG ?= ace:local
ACE_NODE_IMAGE ?= $(shell cat infra/release/ace-node-image.ref)
NIX ?= $(shell command -v nix 2>/dev/null || printf '/nix/var/nix/profiles/default/bin/nix')

.PHONY: help install install-local uninstall-local install-openbao-host uninstall-openbao-host bootstrap-openbao-local install-gitops-local e2e-gitops-local local-forward install-python-providers check lint lint-ts lint-rust probe-providers verify build test feedback-preflight paired-harbor-preflight acquire-repobench-r convert-repobench-r resolve-repobench-r harbor-task-identities freeze-feedback-tasks adapt-repobench-r collect-feedback-loop report-feedback-summary report-harbor-retrieval ace-image clean

help: ## Show available commands
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "%-12s %s\n", $$1, $$2}'

install: ## Install pinned dependencies
	npm ci

install-local: ## Install local Python tools, k3s, FalkorDB and the ACE/Bifrost Helm release using the locked flake
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh install

uninstall-local: ## Remove ACE Helm releases and units while preserving k3s and local PVC data
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh uninstall

install-openbao-host: ## Install the host OpenBao systemd service with an encrypted static seal credential
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh install-openbao-host

uninstall-openbao-host: ## Remove the OpenBao service while preserving its encrypted seal credential and data
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh uninstall-openbao-host

bootstrap-openbao-local: ## Configure local OpenBao KV, Kubernetes auth, and the passwordless Hermes host agent
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh bootstrap-openbao-local

install-gitops-local: ## Bootstrap Flux for the selected local-k3s deployment strategy after image digests are promoted
	NIX_BIN="$(NIX)" bash scripts/local-environment-entrypoint.sh install-gitops-local

e2e-gitops-local: ## Run local GitOps E2E against one exact promoted bundle (set ACE_DEPLOYMENT_VERSION)
	@test -n "$(ACE_DEPLOYMENT_VERSION)" || { printf '%s\n' 'Set ACE_DEPLOYMENT_VERSION=<major.infra.logic>.' >&2; exit 2; }
	node infra/deployment/e2e-gitops-local.mjs --version "$(ACE_DEPLOYMENT_VERSION)"

.PHONY: enable-hermes-workspaces
enable-hermes-workspaces: ## Enable native Hermes worktree routing in the installed pinned Hermes profile
	python3 scripts/install-hermes-worktree-routing.py $(ARGS)

local-forward: ## Forward the local Bifrost service to 127.0.0.1:8080
	$(NIX) --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$(HOME)/.config/ace/local-kubeconfig" --namespace ace-local port-forward service/bifrost 8080:8080

install-python-providers: ## Install pinned Graphiti and reference Harbor tooling (not required by install-local)
	UV_PROJECT_ENVIRONMENT="$(HOME)/.local/share/ace/local-python" $(NIX) --extra-experimental-features 'nix-command flakes' develop .#default --command uv sync --project . --locked --python python3.13 --no-dev --no-install-project
	ACE_LOCAL_PYTHON="$(HOME)/.local/share/ace/local-python/bin/python" ACE_LOCAL_HARBOR_CLI="$(HOME)/.local/share/ace/local-python/bin/harbor" bash scripts/check-local-python-tools.sh

check: ## Type-check the foundation
	npm run check

lint: lint-ts lint-rust ## Run TypeScript and Rust linters

verify: lint check test build ## Run the complete local quality gate

lint-ts: ## Run ESLint flat-config TypeScript linting
	npm run lint

lint-rust: ## Run rustfmt and Clippy when a Rust crate is present
	@if test -f rust/Cargo.toml; then \
		cargo fmt --manifest-path rust/Cargo.toml --all -- --check; \
		cargo clippy --manifest-path rust/Cargo.toml --all-targets --all-features -- -D warnings; \
	else \
		echo 'No Rust crate is present; rustfmt and Clippy are configured for future benchmark-gated Rust components.'; \
	fi

probe-providers: ## Run the read-only external capability probe
	npm run probe:providers


report-harbor-retrieval: ## Render the production retrieval native-vs-ACE report
	npm run report:harbor-retrieval

feedback-preflight: ## Check local Hermes/Bifrost/k3s agent-loop readiness
	npm run preflight:feedback-loop -- $(ARGS)

paired-harbor-preflight: ## Check frozen inputs for the paired Harbor benchmark
	npm run preflight:paired-harbor -- $(ARGS)


acquire-repobench-r: ## Acquire and pin official RepoBench-R records and source identities
	npm run acquire:repobench-r -- $(ARGS)

convert-repobench-r: ## Convert official RepoBench-R pickle bytes to JSONL
	npm run convert:repobench-r -- $(ARGS)

resolve-repobench-r: ## Resolve exact gold snippet paths against frozen source checkouts
	npm run resolve:repobench-r -- $(ARGS)

harbor-task-identities: ## Hash exact pinned Harbor task/source bytes
	npm run harbor:task-identities -- $(ARGS)


freeze-feedback-tasks: ## Freeze ten main and ten untouched Harbor task identities
	npm run freeze:feedback-tasks -- $(ARGS)

adapt-repobench-r: ## Convert pinned RepoBench-R records and source spans to a holdout
	npm run adapt:repobench-r -- $(ARGS)

collect-feedback-loop: ## Reconcile real Harbor native and ACE optional trials
	npm run collect:feedback-loop -- $(ARGS)

report-feedback-summary: ## Write a hash-linked summary for a real feedback run
	npm run report:feedback-summary -- $(ARGS)

build: ## Compile the foundation
	npm run build

ACE_IMAGE_OUTPUT ?= $(CURDIR)/artifacts/ace-image

ace-image: ## Export a source-verified ACE OCI image using an explicit BuildKit endpoint
	@printf '%s\n' "$(ACE_NODE_IMAGE)" | grep -Eq '^.+@sha256:[a-f0-9]{64}$$' || { echo 'ACE_NODE_IMAGE must be a pinned image@sha256:<64hex>'; exit 2; }
	@mkdir -p "$(dir $(ACE_IMAGE_OUTPUT))"
	bash scripts/build-ace-oci.sh "$(ACE_IMAGE_TAG)" "$(ACE_NODE_IMAGE)" "$(ACE_IMAGE_OUTPUT)"

test: ## Run foundation tests
	npm test

clean: ## Remove generated local artifacts
	rm -rf dist .tsbuildinfo
