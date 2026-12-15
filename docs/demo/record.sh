#!/bin/bash
# 重录 README 动图：每个场景起一个全新的演示环境（docs/demo/world.ts），用 VHS 跑对应的 tape。
# 依赖：mise（仓的 node 版本）、vhs 与 magick（brew install vhs ttyd imagemagick）。用法：docs/demo/record.sh [场景 tape ...]
set -euo pipefail
cd "$(dirname "$0")/../.."
STATE=/tmp/gitgator-demo
if [ $# -eq 0 ]; then
  set -- docs/demo/[0-9]*.tape
fi
for tape in "$@"; do
  rm -rf "$STATE"
  mkdir -p "$STATE"
  mise exec -- node docs/demo/world.ts "$STATE" &
  world=$!
  trap 'kill "$world" 2>/dev/null || true' EXIT
  until [ -f "$STATE/env.sh" ]; do
    kill -0 "$world" 2>/dev/null || { echo "world.ts exited before writing env.sh" >&2; exit 1; }
    sleep 0.2
  done
  vhs "$tape"
  # 静态图给不想从头看动图的人：tape 在每次清屏前与结尾各截一张，这里各裁掉空白、补回边距后竖向拼成一张
  magick "$STATE"/shot-*.png -trim +repage -bordercolor black -border 20 -background black -append \
    "docs/assets/demo/$(basename "$tape" .tape).png"
  kill "$world"
  wait "$world" || true
done
