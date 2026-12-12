#!/usr/bin/env python3
"""Log rosbridge topics from a running runtime as timestamped JSON lines.

    python3 tools/sim/record_topics.py --out run.jsonl /fsm/status /joint_trajectory

Each line is {"t": wall_time, "topic": ..., "msg": ...}. Runs until killed.
"""

import argparse
import json
import signal
import socket
import sys
import time


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("topics", nargs="+")
    parser.add_argument("--port", type=int, default=9095)
    parser.add_argument("--out", required=True)
    options = parser.parse_args()

    for _ in range(50):
        try:
            sock = socket.create_connection(("127.0.0.1", options.port))
            break
        except OSError:
            time.sleep(0.1)
    else:
        print(f"no runtime on port {options.port}", file=sys.stderr)
        return 1
    for topic in options.topics:
        sock.sendall((json.dumps({"op": "subscribe", "topic": topic}) + "\n").encode())

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with open(options.out, "w", encoding="utf-8") as out, sock.makefile("r", encoding="utf-8") as reader:
        for line in reader:
            message = json.loads(line)
            if message.get("op") == "publish":
                out.write(json.dumps({"t": round(time.time(), 4), "topic": message["topic"],
                                      "msg": message["msg"]}) + "\n")
                out.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
