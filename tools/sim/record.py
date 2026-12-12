#!/usr/bin/env python3
"""Record the three simulated hardware runs that the portfolio videos replay.

    python3 tools/sim/record.py arm     # P3 FSM choreography -> course driver -> sim RX200
    python3 tools/sim/record.py ik      # P4 IK square        -> course driver -> sim RX200
    python3 tools/sim/record.py mbot    # P1 A* navigation    -> sim MBot Omni

Each one starts the same processes a lab session would (see LAB.md), with a
simulator where the hardware would be, and writes logs to tools/sim/runs/.
The repos are expected side by side: ../p1-pathplanning, ../p3-fk, ../p4-ik.
"""

import argparse
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORTFOLIO = HERE.parents[1]
REPOS = PORTFOLIO.parent
RUNS = HERE / "runs"
DRIVER = PORTFOLIO / "p6_starter" / "rx200_driver" / "rx200_driver"
PY = sys.executable

MBOT_GOALS = [(-2.2, 1.0), (2.4, 0.4), (0.0, -1.8)]


def wait_port(port, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"nothing listening on {port}")


class Procs:
    def __init__(self):
        self.procs = []

    def start(self, args, cwd, log=None):
        out = open(RUNS / log, "w") if log else subprocess.DEVNULL
        proc = subprocess.Popen(args, cwd=cwd, stdout=out, stderr=subprocess.STDOUT)
        self.procs.append(proc)
        return proc

    def stop(self):
        for proc in reversed(self.procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()


def run(cmd, cwd, log=None):
    with open(RUNS / log, "w") if log else open("/dev/null", "w") as out:
        return subprocess.run(cmd, cwd=cwd, stdout=out, stderr=subprocess.STDOUT).returncode


def arm_stack(procs, tag):
    p3 = REPOS / "p3-fk"
    procs.start([PY, "-m", "src.main", "--arm"], p3, f"{tag}_p3.log")
    wait_port(9095)
    procs.start([PY, str(HERE / "record_topics.py"), "--out", str(RUNS / f"{tag}_topics.jsonl"),
                 "/fsm/status", "/joint_trajectory", "/xform_world"], p3)
    procs.start([PY, str(HERE / "sim_rx200.py"), "--driver", str(DRIVER),
                 "--log", str(RUNS / f"{tag}_arm.jsonl")], PORTFOLIO, f"{tag}_driver.log")
    time.sleep(5)  # the driver lifts the arm out of its holder first


def record_arm(procs):
    arm_stack(procs, "p3")
    p3 = REPOS / "p3-fk"
    run([PY, "tools/fsm_deploy.py", "fsm/rx200_survey.json"], p3, "p3_deploy.log")
    time.sleep(34)
    run([PY, "tools/fsm_deploy.py", "--home"], p3, "p3_home.log")
    time.sleep(9)


def record_ik(procs):
    p4 = REPOS / "p4-ik"
    procs.start([PY, "-m", "src.main", "--port", "9096"], p4, "p4_ik_server.log")
    wait_port(9096)
    arm_stack(procs, "p4")
    run([PY, "tools/ik_arm_demo.py", "--urdf", str(DRIVER / "urdf" / "rx200.urdf")], p4, "p4_demo.log")
    time.sleep(1.5)


def record_mbot(procs):
    p1 = REPOS / "p1-pathplanning"
    procs.start([PY, "-m", "src.main"], p1, "p1_runtime.log")
    wait_port(9095)
    procs.start([PY, str(HERE / "sim_mbot_bridge.py"), "--log", str(RUNS / "p1_mbot.jsonl")],
                PORTFOLIO, "p1_bridge.log")
    wait_port(5005)
    time.sleep(1.5)
    for i, (x, y) in enumerate(MBOT_GOALS):
        code = run([PY, "tools/mbot/mbot_navigate.py", "--host", "127.0.0.1", "--goal", str(x), str(y),
                    "--json", str(RUNS / f"p1_plan{i}.json"), "--svg", "/dev/null"],
                   p1, f"p1_nav{i}.log")
        if code:
            raise RuntimeError(f"navigation to {(x, y)} failed; see runs/p1_nav{i}.log")
        time.sleep(1.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("which", choices=["arm", "ik", "mbot"])
    which = parser.parse_args().which
    RUNS.mkdir(exist_ok=True)
    procs = Procs()
    try:
        {"arm": record_arm, "ik": record_ik, "mbot": record_mbot}[which](procs)
    finally:
        procs.stop()
    print(f"recorded {which} into {RUNS}")


if __name__ == "__main__":
    main()
