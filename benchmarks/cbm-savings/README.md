# CBM token-savings evaluation inputs

This directory contains the pinned upstream Codebase Memory v0.12.1 TypeScript D1-D5 question set and a source-derived oracle for ACE adaptation.

The question wording comes from Codebase Memory v0.12.1's working TypeScript evaluation-plan section. That document is a plan rather than a completed result set. The original published 120x five-query report does not include its original questions or raw artifacts, so these tasks must not be presented as an exact reproduction.

The treatment arm uses the normal agent-facing Bifrost route. ACE fetches source context internally through the pinned Codebase Memory CLI. The baseline uses the same Hermes model, tools, task source and Bifrost endpoint with ACE context disabled. No CBM command is exposed to Hermes.

The experiment uses three fresh paired sessions per question, the fixed model/reasoning identity in the question manifest, and source-oracle scoring with the upstream PASS/PARTIAL/FAIL rubric. Provider usage and every Hermes tool invocation are captured directly from session exports. Cached and reasoning counts remain subsets. Observed token ratios stay separate from causal attribution and general route certification.

`trpc-05ad118-oracle.json` records verified facts at the pinned source commit, including absent symbols and workspaces, so graders do not assume placeholders in the upstream questions are true.

Upstream references: [evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md), [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md).
