# Synthetic Harbor infrastructure acceptance fixture

This fixture is not a benchmark, a Hermes task, or provider-wire evidence.
It exercises Harbor's real Oracle agent, prebuilt image setup, task workdir,
verifier execution, log collection and byte-exact binary artifact transfer.
The acceptance script materializes task.toml with the same digest-pinned
public image for Docker and Kubernetes. No model or credential is needed.
