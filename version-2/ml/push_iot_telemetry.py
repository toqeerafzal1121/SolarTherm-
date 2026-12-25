"""
SOLARTHERM v2.0 / DRDO — Field IoT Sensor Telemetry Streamer
Streams realistic or hardware-bridged shelter sensor packets (SHT31, DS18B20, Pyranometer)
to the SOLARTHERM Digital Twin endpoint (POST /api/telemetry).
Usage: python ml/push_iot_telemetry.py --url http://localhost:3002/api/telemetry --once
"""

import argparse
import json
import math
import time
import requests


def build_packet(step=0):
    t_out = round(-21.5 + 4.5 * math.sin(step * 0.25), 1)
    t_in = round(17.8 + 0.9 * math.sin(step * 0.25 - 0.5), 1)
    ghi = max(0, int(620 * math.sin(max(0, (step % 24 - 7) * math.pi / 10))))
    return {
        "deviceId": "SOLARTHERM-NODE-01",
        "indoorTemp": t_in,
        "outdoorTemp": t_out,
        "solarGHI": ghi,
        "humidity": 36,
        "pressure": 66.5,
        "airQualityPPM": 465,
        "storageTemp": round(t_in + 1.1, 1),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://localhost:3002/api/telemetry")
    parser.add_argument("--interval", type=float, default=5.0)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()

    step = 11
    while True:
        pkt = build_packet(step)
        resp = requests.post(args.url, json=pkt, timeout=5)
        resp.raise_for_status()
        print(f"Pushed telemetry -> {json.dumps(pkt)}")
        if args.once:
            break
        step += 1
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
