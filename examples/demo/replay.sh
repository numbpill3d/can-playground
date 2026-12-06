#!/usr/bin/env bash
# Replay the synthetic demo log onto a virtual CAN interface (no hardware,
# nothing leaves the machine). Needs can-utils and a vcan interface:
#   sudo modprobe vcan
#   sudo ip link add dev vcan0 type vcan && sudo ip link set up vcan0
# Then in CAN Frame Playground: pick vcan0 -> Start Capture, and run:
#   examples/demo/replay.sh            # real-time, loops forever
#   examples/demo/replay.sh 1          # play once
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
loops="${1:-0}"            # 0 = infinite
ip link show vcan0 >/dev/null 2>&1 || { echo "vcan0 not found (see header)"; exit 1; }
command -v canplayer >/dev/null || { echo "canplayer not found: install can-utils"; exit 1; }
exec canplayer -I "$here/bench_drive.log" -l "${loops/#0/i}" vcan0=vcan0
