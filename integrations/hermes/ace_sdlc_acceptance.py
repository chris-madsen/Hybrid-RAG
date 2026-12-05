"""Matched Harbor SDLC evidence comparison, not a benchmark launcher.

Use existing Harbor job/task/result and native Gateway audit readers to obtain
actual observations. The protected reviewer verifies the raw evidence and
independence before supplying these records. This validator has no release,
owner-decision or provider permission side effect.
"""
from .ace_sdlc_binding import digest, hex_id, token, require

TREATMENTS = {"skills-only": (False, 1), "enforced-serial": (True, 1),
              "enforced-parallel": (True, 3)}
SCENARIOS = {"T0", "T1", "T2", "hotfix"}
METRICS = ("input_tokens", "output_tokens", "billed_units", "cost_micros",
           "elapsed_ms", "retries", "rework", "idle_ready_ms", "overhead_ms")


def _int(value):
    return type(value) is int and value >= 0


def assess_matched_trials(experiment, observations, *, expected_experiment_digest,
                          evidence_kind):
    """Match every trial across treatments, retaining failures and unknowns.

    A digest identifies evidence; it does not authenticate a raw Harbor result.
    The host must verify exact native wire, sessions, all workers' usage and
    independent oracles. Synthetic fixtures never become observed evidence.
    """
    require(type(experiment) is dict and set(experiment) == {
        "source_sha", "model", "effort", "environment_digest", "permissions_digest",
        "policy_digest", "cases", "treatments"}, "INVALID_EXPERIMENT")
    require(hex_id(experiment["source_sha"], 40) and all(hex_id(experiment[k]) for k in
            ("environment_digest", "permissions_digest", "policy_digest"))
            and all(type(experiment[k]) is str and experiment[k] for k in ("model","effort"))
            and hex_id(expected_experiment_digest) and digest(experiment) == expected_experiment_digest,
            "EXPERIMENT_BINDING_MISMATCH")
    cases = experiment["cases"]
    require(type(cases) is list and cases and all(type(c) is dict and set(c) == {
            "id", "scenario", "input_digest", "oracle_digest", "repeats"}
            and token(c["id"]) and c["scenario"] in SCENARIOS
            and hex_id(c["input_digest"]) and hex_id(c["oracle_digest"])
            and type(c["repeats"]) is int and 1 <= c["repeats"] <= 100 for c in cases),
            "INVALID_FROZEN_CASES")
    require(len({c["id"] for c in cases}) == len(cases)
            and {c["scenario"] for c in cases} == SCENARIOS, "INCOMPLETE_CASE_MATRIX")
    configs = experiment["treatments"]
    require(type(configs) is dict and set(configs) == set(TREATMENTS), "INVALID_TREATMENTS")
    for arm, (enforced, slots) in TREATMENTS.items():
        v = configs[arm]
        require(type(v) is dict and set(v) == {"enforced", "slots", "config_digest"}
                and v["enforced"] is enforced and type(v["slots"]) is int and v["slots"] == slots
                and hex_id(v["config_digest"]), "TREATMENT_NOT_DISTINCT")
    require(len({v["config_digest"] for v in configs.values()}) == 3, "TREATMENT_CONFIG_REUSED")
    require(evidence_kind in ("offline-fixture", "observed") and type(observations) is list,
            "INVALID_EVIDENCE_KIND")
    by_case = {c["id"]: c for c in cases}
    expected = {(arm, c["id"], n) for arm in TREATMENTS for c in cases
                for n in range(1, c["repeats"]+1)}
    seen, trial_ids, raw_results = set(), set(), set()
    grouped = {arm: [] for arm in TREATMENTS}
    for v in observations:
        require(type(v) is dict and set(v) == {"arm", "case", "repeat", "trial_id",
            "experiment_digest", "config_digest", "input_digest", "oracle_digest",
            "harbor_result_digest", "native_trace_digest", "wire_digest", "verifier",
            "independent_result_digest", "claimed_accepted", "correct", "metrics"}, "INVALID_TRIAL")
        key = (v["arm"], v["case"], v["repeat"])
        require(type(v["repeat"]) is int and key in expected and key not in seen,
                "DUPLICATE_OR_FOREIGN_TRIAL")
        seen.add(key)
        case = by_case[v["case"]]
        require(v["experiment_digest"] == expected_experiment_digest
                and v["config_digest"] == configs[v["arm"]]["config_digest"]
                and v["input_digest"] == case["input_digest"]
                and v["oracle_digest"] == case["oracle_digest"], "UNMATCHED_TRIAL")
        require(token(v["trial_id"]) and v["trial_id"] not in trial_ids
                and token(v["verifier"]) and v["verifier"] != v["trial_id"]
                and hex_id(v["harbor_result_digest"]) and v["harbor_result_digest"] not in raw_results,
                "REUSED_TRIAL_EVIDENCE")
        trial_ids.add(v["trial_id"])
        raw_results.add(v["harbor_result_digest"])
        require(all(v[k] is None or hex_id(v[k]) for k in
                    ("native_trace_digest", "wire_digest", "independent_result_digest"))
                and type(v["claimed_accepted"]) is bool
                and (v["correct"] is None or type(v["correct"]) is bool), "INVALID_TRIAL_PROOF")
        require(type(v["metrics"]) is dict and set(v["metrics"]) == set(METRICS)
                and all(x is None or _int(x) for x in v["metrics"].values()), "INVALID_TRIAL_METRICS")
        grouped[v["arm"]].append(v)
    complete = seen == expected
    summary = {}
    unknown = not complete
    for arm, trials in grouped.items():
        proof_known = all(v["correct"] is not None and all(v[k] is not None for k in
                          ("native_trace_digest", "wire_digest", "independent_result_digest")) for v in trials)
        totals = {k: (sum(v["metrics"][k] for v in trials) if trials and
                      all(v["metrics"][k] is not None for v in trials) else None) for k in METRICS}
        all_known = proof_known and all(v is not None for v in totals.values())
        unknown |= not all_known
        accepted_correct = sum(v["claimed_accepted"] and v["correct"] is True for v in trials)
        false_accepts = (sum(v["claimed_accepted"] and v["correct"] is False for v in trials)
                         if proof_known else None)
        tokens = (totals["input_tokens"] + totals["output_tokens"]
                  if totals["input_tokens"] is not None and totals["output_tokens"] is not None else None)
        summary[arm] = dict(trials=len(trials), accepted_correct=accepted_correct,
                            false_accepts=false_accepts, totals=totals,
                            tokens_per_accepted=(tokens / accepted_correct if complete and all_known
                                and tokens is not None and accepted_correct else None))
    # No release threshold or savings claim is inferred by this structural checker.
    return dict(status="INCOMPLETE" if unknown else
                "STRUCTURAL_ONLY" if evidence_kind == "offline-fixture" else "REVIEWABLE_OBSERVATIONS",
                complete=complete, arms=summary, grants_release=False, grants_egress=False)
