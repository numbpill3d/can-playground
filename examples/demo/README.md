# Demo dataset: synthetic bench network

**Everything in this folder is synthetic.** It models a small, made-up bench
network (`BENCH_ECU`). It is not a capture from a real vehicle, and the message
layout does not match any manufacturer's. It is safe to share, teach with and
put on a projector.

## Scenario (90 s)

| Time | What happens |
|---|---|
| 0–10 s | Idle at 800 rpm. Front-left door opens at 3 s and closes at 6 s |
| 10–25 s | Accelerate from 0 to 60 km/h, shifting through gears 1→3 |
| 25–45 s | Cruise near 60 km/h |
| 45–55 s | Left blinker on. Lateral acceleration and yaw rate during the turn |
| 55–70 s | Cruise |
| 70–82 s | Brake to a stop |
| 86 s | Front-left door opens |

## Messages

| ID | Name | Rate | Teaches |
|---|---|---|---|
| `0C9` | EngineData | 100 Hz | 16-bit Intel RPM, offset temperature, 4-bit rolling counter, checksum byte |
| `1F5` | VehicleSpeed | 50 Hz | **Motorola (big-endian)** 16-bit speed, brake bit, 3-bit gear |
| `2A0` | BodyStatus | 10 Hz | Single-bit flags: doors, blinker (try the Bit Map tab) |
| `3E8` | Heartbeat | 1 Hz | Fully static frame (try "hide static") |
| `4F0` | ImuData | 200 Hz | Noisy **signed** values, including a Motorola signed yaw rate |
| `18FEF100` | WheelSpeedJ | 10 Hz | 29-bit extended ID in a J1939-style layout |
| `6A0` | BatteryDiag | 5 Hz | **Multiplexed** signals (`M` / `m1` / `m2`) |

## Files

| File | In git | Purpose |
|---|---|---|
| `generate_demo.py` | yes | Seeded generator (stdlib only). Writes everything below |
| `bench_drive.log` | yes | candump `-L` format |
| `bench_drive.dbc` | yes | Signal definitions |
| `bench_drive.asc`, `.trc` | generated | The same frames in Vector ASC and PCAN TRC v1.1 formats |
| `ground_truth.csv` | generated | The physical value behind every signal in every frame |
| `bench_drive.session.json` | generated | Log with all signals and ID labels applied (`node make_session.mjs`) |
| `replay.sh` | yes | Replays the log onto `vcan0` to demo live capture |

```sh
python3 examples/demo/generate_demo.py          # regenerate (deterministic, --seed 2133)
node examples/demo/make_session.mjs             # annotated session file
python3 examples/demo/generate_demo.py --stress 1000000 -o /tmp/stress   # 1M-frame log
```

## Verification

`npm test` regenerates the dataset. It then decodes every signal of every
frame with the app's decoder and checks each value against `ground_truth.csv`
to within half a quantisation step. The decoder was also cross-checked against
[cantools](https://github.com/cantools/cantools): it matched all 120,780
signal values with 0 mismatches. The `.asc` and `.trc` versions are read by
[python-can](https://github.com/hardbyte/python-can) and the app with
identical results (`npm run crosscheck` runs both checks).
