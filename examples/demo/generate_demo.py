#!/usr/bin/env python3
"""
Synthetic CAN bench dataset generator for CAN Frame Playground.

Everything produced here is SYNTHETIC. It models a small, made-up bench
network ("BENCH_ECU"); it is not a capture from any real vehicle, and the
message layout does not correspond to any manufacturer.

Scenario (90 s): idle -> door open/close -> accelerate through gears ->
cruise -> left turn with blinker -> cruise -> brake -> stop -> door open.

Outputs (default: alongside this script):
  bench_drive.log        candump -L format
  bench_drive.asc        Vector ASCII format
  bench_drive.trc        PCAN-View .trc v1.1 format
  bench_drive.dbc        signal definitions for the network
  ground_truth.csv       physical signal values used to build every frame

Usage:
  python3 generate_demo.py                       # demo dataset
  python3 generate_demo.py --stress 1000000 -o /tmp/stress   # large log only
Stdlib only; deterministic for a given --seed.
"""
import argparse
import math
import os
import random

DURATION = 90.0
T0 = 1000.0  # neutral base timestamp (no wall-clock info leaks into the data)

# ── message definitions (id, period_s, extended) ────────────────────────────
MSGS = {
    "EngineData":   (0x0C9,      0.010, False),
    "VehicleSpeed": (0x1F5,      0.020, False),
    "BodyStatus":   (0x2A0,      0.100, False),
    "Heartbeat":    (0x3E8,      1.000, False),
    "ImuData":      (0x4F0,      0.005, False),
    "WheelSpeedJ":  (0x18FEF100, 0.100, True),
    "BatteryDiag":  (0x6A0,      0.200, False),
}

DBC = """VERSION ""

NS_ :

BS_:

BU_: BENCH_ECU

BO_ 201 EngineData: 8 BENCH_ECU
 SG_ EngineRPM : 0|16@1+ (0.25,0) [0|16383.75] "rpm" Vector__XXX
 SG_ CoolantTemp : 16|8@1+ (1,-40) [-40|215] "degC" Vector__XXX
 SG_ ThrottlePos : 24|8@1+ (0.4,0) [0|100] "%" Vector__XXX
 SG_ RollingCounter : 48|4@1+ (1,0) [0|15] "" Vector__XXX
 SG_ Checksum : 56|8@1+ (1,0) [0|255] "" Vector__XXX

BO_ 501 VehicleSpeed: 8 BENCH_ECU
 SG_ Speed : 7|16@0+ (0.01,0) [0|655.35] "km/h" Vector__XXX
 SG_ BrakePressed : 16|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ Gear : 20|3@1+ (1,0) [0|7] "" Vector__XXX

BO_ 672 BodyStatus: 8 BENCH_ECU
 SG_ DoorFL : 0|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ DoorFR : 1|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ DoorRL : 2|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ DoorRR : 3|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ BlinkerLeft : 4|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ BlinkerRight : 5|1@1+ (1,0) [0|1] "" Vector__XXX
 SG_ Headlights : 6|1@1+ (1,0) [0|1] "" Vector__XXX

BO_ 1000 Heartbeat: 8 BENCH_ECU
 SG_ NodeId : 0|8@1+ (1,0) [0|255] "" Vector__XXX
 SG_ SwVersion : 8|16@1+ (1,0) [0|65535] "" Vector__XXX

BO_ 1264 ImuData: 8 BENCH_ECU
 SG_ LatAccel : 0|16@1- (0.001,0) [-32.768|32.767] "g" Vector__XXX
 SG_ LongAccel : 16|16@1- (0.001,0) [-32.768|32.767] "g" Vector__XXX
 SG_ YawRate : 39|16@0- (0.01,0) [-327.68|327.67] "deg/s" Vector__XXX

BO_ 2566844672 WheelSpeedJ: 8 BENCH_ECU
 SG_ WheelBasedSpeed : 8|16@1+ (0.00390625,0) [0|255.996] "km/h" Vector__XXX

BO_ 1696 BatteryDiag: 8 BENCH_ECU
 SG_ DiagPage M : 0|8@1+ (1,0) [0|255] "" Vector__XXX
 SG_ BatteryVoltage m1 : 8|16@1+ (0.01,0) [0|655.35] "V" Vector__XXX
 SG_ AmbientTemp m2 : 8|8@1+ (1,-40) [-40|215] "degC" Vector__XXX

CM_ "SYNTHETIC bench network for CAN Frame Playground demos. Not a real vehicle.";
"""


# ── bit packing (DBC semantics; mirrors what the app must decode) ───────────
def put_intel(buf, start, length, raw):
    for i in range(length):
        pos = start + i
        if (raw >> i) & 1:
            buf[pos >> 3] |= 1 << (pos & 7)


def put_motorola(buf, start, length, raw):
    pos = start
    for i in range(length):
        if (raw >> (length - 1 - i)) & 1:
            buf[pos >> 3] |= 1 << (pos & 7)
        pos = pos + 15 if pos % 8 == 0 else pos - 1


def to_raw(value, factor, offset, length, signed):
    raw = int(round((value - offset) / factor))
    lo, hi = (-(1 << (length - 1)), (1 << (length - 1)) - 1) if signed else (0, (1 << length) - 1)
    raw = max(lo, min(hi, raw))
    return raw & ((1 << length) - 1)


# ── vehicle model ───────────────────────────────────────────────────────────
GEAR_TOP = [0, 20, 38, 58, 80, 200]  # km/h upshift points


def state_at(t):
    """Physical ground truth at scenario time t (seconds from start)."""
    s = {}
    # speed profile (km/h)
    if t < 10:
        v = 0.0
    elif t < 25:
        v = 60.0 * ((t - 10) / 15) ** 0.85
    elif t < 70:
        v = 60.0 + (1.5 * math.sin((t - 25) / 4.0))
    elif t < 82:
        v = max(0.0, 60.0 * (1 - (t - 70) / 12))
    else:
        v = 0.0
    s["Speed"] = round(v, 2)
    gear = 0 if v < 0.5 and t < 10 else next(g for g in range(1, 6) if v < GEAR_TOP[g])
    if t >= 82:
        gear = 0
    s["Gear"] = gear
    braking = 70 <= t < 83
    s["BrakePressed"] = 1 if braking else 0
    # rpm from gear ratio, idle floor; gentle shift dips happen naturally
    ratio = [0, 110, 62, 42, 32, 26][gear]
    rpm = 800 if gear == 0 else max(900, v * ratio)
    s["EngineRPM"] = round(min(rpm, 6500), 2)
    accel_phase = 10 <= t < 25
    s["ThrottlePos"] = 0.0 if braking else (55.0 if accel_phase else (14.0 if 25 <= t < 70 else 0.0))
    s["CoolantTemp"] = round(min(90, 45 + t * 0.8))
    # body
    s["DoorFL"] = 1 if (3 <= t < 6) or t >= 86 else 0
    s["DoorFR"] = 0
    s["DoorRL"] = 0
    s["DoorRR"] = 0
    s["Headlights"] = 1
    blink_on = 45 <= t < 55
    s["BlinkerLeft"] = 1 if blink_on and (int((t - 45) / 0.333) % 2 == 0) else 0
    s["BlinkerRight"] = 0
    # IMU
    s["LongAccel"] = 0.18 if accel_phase else (-0.14 if braking and v > 0 else 0.0)
    s["LatAccel"] = 0.22 * math.sin((t - 47) / 8 * math.pi) if 47 <= t < 55 else 0.0
    s["YawRate"] = 9.0 * math.sin((t - 47) / 8 * math.pi) if 47 <= t < 55 else 0.0
    s["WheelBasedSpeed"] = v
    s["BatteryVoltage"] = 12.6 if gear == 0 and t < 10 else 14.1
    s["AmbientTemp"] = 21
    return s


def build_frames(seed):
    rng = random.Random(seed)
    events = []  # (t, name)
    for name, (_, period, _) in MSGS.items():
        phase = rng.uniform(0, period)
        t = phase
        while t < DURATION:
            jitter = rng.gauss(0, period * 0.01)
            events.append((max(0.0, t + jitter), name))
            t += period
    events.sort()
    # A bus serialises frames: keep timestamps strictly increasing at the
    # microsecond resolution the log formats use (one 8-byte frame at
    # 500 kbit/s takes ~0.25 ms, so a 1 µs floor is conservative).
    last = -1.0
    for i, (t, name) in enumerate(events):
        t = max(round(t, 6), round(last + 1e-6, 6))
        events[i] = (t, name)
        last = t

    counter = 0
    diag_page = 1
    frames, truth = [], []
    for t, name in events:
        s = state_at(t)
        buf = bytearray(8)
        values = {}
        if name == "EngineData":
            rpm = s["EngineRPM"] + rng.gauss(0, 6) if s["EngineRPM"] else 0
            values = {"EngineRPM": rpm, "CoolantTemp": s["CoolantTemp"], "ThrottlePos": s["ThrottlePos"]}
            put_intel(buf, 0, 16, to_raw(rpm, 0.25, 0, 16, False))
            put_intel(buf, 16, 8, to_raw(s["CoolantTemp"], 1, -40, 8, False))
            put_intel(buf, 24, 8, to_raw(s["ThrottlePos"], 0.4, 0, 8, False))
            put_intel(buf, 48, 4, counter)
            values["RollingCounter"] = counter
            counter = (counter + 1) & 0xF
            buf[7] = sum(buf[0:7]) & 0xFF
            values["Checksum"] = buf[7]
        elif name == "VehicleSpeed":
            values = {k: s[k] for k in ("Speed", "BrakePressed", "Gear")}
            put_motorola(buf, 7, 16, to_raw(s["Speed"], 0.01, 0, 16, False))
            put_intel(buf, 16, 1, s["BrakePressed"])
            put_intel(buf, 20, 3, s["Gear"])
        elif name == "BodyStatus":
            for bit, k in enumerate(["DoorFL", "DoorFR", "DoorRL", "DoorRR", "BlinkerLeft", "BlinkerRight", "Headlights"]):
                put_intel(buf, bit, 1, s[k])
                values[k] = s[k]
        elif name == "Heartbeat":
            buf[:] = bytes([0x42, 0x03, 0x01, 0x00, 0xAA, 0x55, 0xAA, 0x55])
            values = {"NodeId": 0x42, "SwVersion": 0x0103}
        elif name == "ImuData":
            lat = s["LatAccel"] + rng.gauss(0, 0.015)
            lon = s["LongAccel"] + rng.gauss(0, 0.015)
            yaw = s["YawRate"] + rng.gauss(0, 0.2)
            values = {"LatAccel": lat, "LongAccel": lon, "YawRate": yaw}
            put_intel(buf, 0, 16, to_raw(lat, 0.001, 0, 16, True))
            put_intel(buf, 16, 16, to_raw(lon, 0.001, 0, 16, True))
            put_motorola(buf, 39, 16, to_raw(yaw, 0.01, 0, 16, True))
        elif name == "WheelSpeedJ":
            values = {"WheelBasedSpeed": s["WheelBasedSpeed"]}
            buf[0] = 0xFF
            put_intel(buf, 8, 16, to_raw(s["WheelBasedSpeed"], 1 / 256, 0, 16, False))
            buf[3:8] = b"\xFF" * 5
        elif name == "BatteryDiag":
            buf[0] = diag_page
            values = {"DiagPage": diag_page}
            if diag_page == 1:
                put_intel(buf, 8, 16, to_raw(s["BatteryVoltage"], 0.01, 0, 16, False))
                values["BatteryVoltage"] = s["BatteryVoltage"]
            else:
                put_intel(buf, 8, 8, to_raw(s["AmbientTemp"], 1, -40, 8, False))
                values["AmbientTemp"] = s["AmbientTemp"]
            diag_page = 2 if diag_page == 1 else 1
        can_id, _, ext = MSGS[name]
        frames.append((T0 + t, can_id, ext, bytes(buf)))
        truth.append((T0 + t, name, values))
    return frames, truth


# ── writers ─────────────────────────────────────────────────────────────────
def fmt_id(can_id, ext, width_std=3):
    return f"{can_id:08X}" if ext else f"{can_id:0{width_std}X}"


def write_candump(path, frames):
    with open(path, "w") as f:
        for ts, cid, ext, data in frames:
            f.write(f"({ts:.6f}) vcan0 {fmt_id(cid, ext)}#{data.hex().upper()}\n")


def write_asc(path, frames):
    with open(path, "w") as f:
        f.write("date Thu Jan 1 00:00:00.000 am 1970\nbase hex  timestamps absolute\n")
        f.write("internal events logged\n// SYNTHETIC bench data - CAN Frame Playground demo\n")
        f.write("Begin Triggerblock\n")
        for ts, cid, ext, data in frames:
            idtxt = f"{cid:X}x" if ext else f"{cid:X}"
            f.write(f"   {ts - T0:.6f} 1  {idtxt:<12} Rx   d {len(data)} {' '.join(f'{b:02X}' for b in data)}\n")
        f.write("End TriggerBlock\n")


def write_trc(path, frames):
    with open(path, "w") as f:
        f.write(";$FILEVERSION=1.1\n;   SYNTHETIC bench data - CAN Frame Playground demo\n")
        f.write(";   Message Number\n;   |         Time Offset (ms)\n")
        for i, (ts, cid, ext, data) in enumerate(frames, 1):
            idtxt = f"{cid:08X}" if ext else f"{cid:04X}"
            f.write(f"{i:>7})  {(ts - T0) * 1000:>11.1f}  Rx  {idtxt:>8}  {len(data)}  {' '.join(f'{b:02X}' for b in data)}\n")


def write_truth(path, truth):
    with open(path, "w") as f:
        f.write("timestamp,message,signal,value\n")
        for ts, name, values in truth:
            for k, v in values.items():
                f.write(f"{ts:.6f},{name},{k},{v:.6f}\n")


def write_stress(path, n, seed):
    rng = random.Random(seed)
    ids = [rng.randrange(0x100, 0x7FF) for _ in range(60)]
    with open(path, "w") as f:
        for i in range(n):
            cid = ids[i % len(ids)]
            data = bytes([(i >> 8) & 0xFF, i & 0xFF, rng.randrange(256)] + [cid & 0xFF] * 5)
            f.write(f"({T0 + i * 0.0002:.6f}) vcan0 {cid:03X}#{data.hex().upper()}\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--out", default=os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--seed", type=int, default=2133)
    ap.add_argument("--stress", type=int, metavar="N", help="write only stress.log with N frames")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    if a.stress:
        p = os.path.join(a.out, "stress.log")
        write_stress(p, a.stress, a.seed)
        print(f"wrote {p} ({a.stress} frames)")
        return
    frames, truth = build_frames(a.seed)
    write_candump(os.path.join(a.out, "bench_drive.log"), frames)
    write_asc(os.path.join(a.out, "bench_drive.asc"), frames)
    write_trc(os.path.join(a.out, "bench_drive.trc"), frames)
    write_truth(os.path.join(a.out, "ground_truth.csv"), truth)
    with open(os.path.join(a.out, "bench_drive.dbc"), "w") as f:
        f.write(DBC)
    print(f"wrote {len(frames)} frames over {DURATION:.0f}s to {a.out}")


if __name__ == "__main__":
    main()
