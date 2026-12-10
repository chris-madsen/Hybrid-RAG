# D2 source-oracle review

Use the final-answer protocol from PR #803. This tool is intentionally an offline review handoff, not an automatic keyword grader, another model route, or a production gate.

```sh
python scripts/review_harbor_cbm_d2.py prepare --native /path/to/native/trial --cbm /path/to/cbm/trial --output /new/private/review-bundle
```

Send only `review-packet.json` to an independent reviewer who can inspect the pinned tRPC source. Keep `private-binding.json` private until the review is complete. The exact answers and their hashes are retained; opaque randomized identifiers replace arm labels. Answers can self-identify their tools, so this is not proof of blindness. The packet includes the immutable v3 source oracle, the question, and criteria derived from them. For the depth-two inbound criterion the reviewer must inspect the source, because the oracle does not enumerate every second-level caller.

The reviewer returns JSON with `schemaVersion: 1`, `packetSha256` (SHA-256 of exact packet bytes), `reviewer` (identity), and `items`, one per opaque ID:

```json
{
  "id": "<packet item id>",
  "grade": "partial",
  "reason": "Source-grounded explanation of the overall grade",
  "findings": {
    "<each criterion id>": {
      "verdict": "incomplete",
      "reason": "Explain the omission with pinned file and line evidence"
    }
  },
  "additionalIncorrectClaims": []
}
```

A supported or contradicted finding must include `quote` containing exact answer text. Supported requires both the correct relationship and source citation in the answer. PASS requires every criterion supported and no additional incorrect claim. PARTIAL and FAIL are reviewer judgments under the frozen rubric, not keyword counts. Run:

```sh
python scripts/review_harbor_cbm_d2.py adjudicate --bundle /new/private/review-bundle --review /path/to/reviewer.json --output /new/report.json
```

The report binds the reviewer decision, packet, source oracle, question, answer, original trial, trajectory and session digests. It never rewrites Harbor rewards or historical trial results. Independence is not certified by this tool, and the report cannot establish a 5x saving. Independent reviewer identity and actual physical usage still need separate evidence.
