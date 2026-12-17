#!/usr/bin/env python3
"""th_params/config/registry.yaml -> web_ui/src/generated/two_point_min_spacing.json

WebUI は YAML を読めないので、registry の two_point_min_spacing_m（正本）を
JSON へ渡す。地図タップの向きドラッグの下限の判定に使う（#76。画面に直書きしない）。

使い方（リポジトリルートから）:
    python3 th_ws/web_ui/scripts/gen_two_point_min_spacing.py .
"""
import json
import pathlib
import sys

import yaml

ROOT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
SRC = ROOT / "th_ws/src/th_params/config/registry.yaml"
OUT = ROOT / "th_ws/web_ui/src/generated/two_point_min_spacing.json"

data = yaml.safe_load(SRC.read_text(encoding="utf-8"))
if not isinstance(data, list):
    sys.exit(f"registry.yaml からリストを読めなかった: {SRC}")

value = None
for row in data:
    if row.get("name") == "two_point_min_spacing_m":
        value = row.get("value")

if value is None:
    sys.exit("two_point_min_spacing_m を読めなかった。registry.yaml の書式を確認すること")

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(
    json.dumps({"two_point_min_spacing_m": value}, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
    encoding="utf-8",
)
print(f"two_point_min_spacing_m={value} -> {OUT.relative_to(ROOT)}")
