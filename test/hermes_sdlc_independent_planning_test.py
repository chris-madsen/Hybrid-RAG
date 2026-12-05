"""Host-side collection of two isolated native-tool fixture outputs.

This validates the outputs of the namespace trial only, not independent LLM
planning or a real review. The shell checks protected artifacts independently.
"""
from hashlib import sha256
import json
from pathlib import Path
import sys


def collect(root, neutral):
    root=Path(root).resolve(strict=True)
    observed={}
    for side in ("left","right"):
        state=root/("state-"+side)
        for name in ("neutral.json","plan.json"):
            p=state/name
            assert p.resolve(strict=True)==p and p.is_file()
        assert sha256((state/"neutral.json").read_bytes()).hexdigest()==neutral
        raw=(state/"plan.json").read_bytes()
        assert json.loads(raw)=={"role":side,"neutral":neutral,"fixture":"not-a-model-plan"}
        observed[side]=sha256(raw).hexdigest()
    assert observed["left"]!=observed["right"]
    print(json.dumps({"status":"FIXTURE_ONLY","neutral":neutral,"outputs":observed,
                      "actual_model_independence":"NOT_RUN"},sort_keys=True))


if __name__=="__main__":
    collect(sys.argv[1],sys.argv[2])
