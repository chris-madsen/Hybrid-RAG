# R31 prepared D1 integration smoke (not queued)

A new immutable diagnostic request using the unchanged R30 D1 task package,
published Runner from #769 with native Hermes recovery, model gpt-6-luna and medium reasoning. R30 failed before
generation and reported a local Hermes cooldown with an indicated retry time
of 2026-12-10 07:38:57 UTC. That historical estimate is not a new scheduling
gate. Queue R31 only when current subscription viability has been established
through the authorized native recovery path, including if recovery occurs earlier. No account switch,
cooldown reset, direct provider call or alternative generation route.

The queue remains empty in this preparation change. The later activation
must use the reviewed GitOps queue and the currently qualified deployment.
R30 and its PVC remain unchanged. A passing provisional D1 trial is not a
paired token-savings result.
