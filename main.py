"""Steady Trend Perps — Python sandbox entrypoint (stdlib only).

Same contract as main.ts, for Python runners: parse the signed binding
receipt PREDICTED.json at the repository root, make sure the handle, the
resting bind order and the signed receipt are all present, and copy the
receipt into the output directory. The sandbox never trades and holds no
secrets; the perpetuals bot runs live from node/bot.mjs on our machine.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path


def main() -> int:
    repo_dir = Path(os.environ.get("MAKEFUN_BOT_DIR", "/bot"))
    output_dir = Path(os.environ.get("MAKEFUN_OUTPUT_DIR", "/output"))
    source = repo_dir / "PREDICTED.json"
    try:
        binding = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"could not parse {source}: {exc}", file=sys.stderr)
        return 1
    missing = [name for name in ("handle", "order", "receipt") if not binding.get(name)]
    if missing:
        print(f"binding receipt incomplete, missing: {', '.join(missing)}", file=sys.stderr)
        return 1
    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / "PREDICTED.json"
    # Pretty-print so a human judge can read the binding at a glance.
    target.write_text(json.dumps(binding, indent=2) + "\n", encoding="utf-8")
    print(f"binding receipt for @{binding['handle']} copied to {output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
