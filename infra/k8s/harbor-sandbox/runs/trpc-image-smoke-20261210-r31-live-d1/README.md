# R31 prepared D1 integration smoke (not queued)

A new immutable diagnostic request using the unchanged R30 D1 task package,
published Runner, model gpt-6-luna and medium reasoning. R30 failed before
generation and reported a local Hermes cooldown with an indicated retry time
of 2026-12-10 07:38:57 UTC. Do not queue or execute R31 before that time or
without evidence of current subscription viability. No account switch,
cooldown reset, direct provider call or alternative generation route.

The queue remains empty in this preparation change. The later activation
must use the reviewed GitOps queue and the currently qualified deployment.
R30 and its PVC remain unchanged. A passing provisional D1 trial is not a
paired token-savings result.
