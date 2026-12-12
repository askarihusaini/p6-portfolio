#!/usr/bin/env python3
"""Run the course's RX200 driver closed loop against a simulated arm.

Everything above the servos is the real stack: my P3 runtime (`make arm`)
publishes /joint_trajectory from its finite_state_machine, the course's
`rx200_driver` slew-limits those setpoints and writes them as servo goals,
and publishes the measured arm back on /joint_states so the FSM's arrival
test closes the loop. Only `SimArm` is new: it stands in for the DYNAMIXEL
bus, so nothing here can move real hardware.

The servo model is deliberately simple but keeps the two effects that matter
on the real arm:

* each joint moves toward its goal under the servo's own trapezoidal
  profile (velocity and acceleration limits), and
* the proportional position loop parks a gravity-loaded joint a few
  hundredths of a radian short of its goal -- the reason the course says
  an FSM epsilon below ~0.08 never arrives on this arm.

Every physics step is logged as JSON lines so the renderer can replay the
run frame-accurately:  {"t": wall_time, "q": {joint: rad}, "goal": {...}}

    python3 tools/sim/sim_rx200.py --driver p6_starter/rx200_driver/rx200_driver \
        --log tools/sim/runs/p3_arm.jsonl
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import threading
import time
from pathlib import Path

JOINTS = ("waist", "shoulder", "elbow", "wrist_angle", "wrist_rotate", "gripper")

# Folded into the holder, as the arm sits at the start of a lab session
# (holder.py measured shoulder -1.803 resting in the cradle).
SLEEP_POSE = {"waist": 0.0, "shoulder": -1.80, "elbow": 1.55, "wrist_angle": 0.80,
              "wrist_rotate": 0.0, "gripper": 0.0}

# DYNAMIXEL X-series profile units.
VELOCITY_UNIT = 0.229 * 2 * math.pi / 60       # rad/s per unit (0.229 rpm)
ACCEL_UNIT = 214.577 * 2 * math.pi / 3600      # rad/s^2 per unit (214.577 rev/min^2)

# Steady-state sag per unit of gravity torque, chosen so a horizontal
# outstretched arm parks ~0.035 rad short at the shoulder.
SAG_PER_NM = 0.015
LINK_MASS = {"upper": 0.30, "fore": 0.20, "hand": 0.25}  # kg, rough


def gravity_sag(q: dict[str, float]) -> dict[str, float]:
    """How far each pitch joint parks short of its goal under gravity.

    Planar model in the arm's vertical plane. All three pitch joints rotate
    about +y, and a mass at horizontal reach r (along the arm's facing)
    produces a torque m*g*r about +y, which drives the joint positive.
    """

    g = 9.81
    sh, el, wa = q["shoulder"], q["elbow"], q["wrist_angle"]
    # URDF offsets: shoulder->elbow (0.05, 0, 0.2), elbow->wrist 0.2, wrist->tip ~0.15
    def rot(x, z, a):  # rotate a vector in the x-z plane about +y
        return x * math.cos(a) + z * math.sin(a), -x * math.sin(a) + z * math.cos(a)

    elbow = rot(0.05, 0.2, sh)
    wrist = tuple(a + b for a, b in zip(elbow, rot(0.2, 0.0, sh + el)))
    tip = tuple(a + b for a, b in zip(wrist, rot(0.15, 0.0, sh + el + wa)))
    mid = lambda a, b: ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    upper_c, fore_c, hand_c = mid((0, 0), elbow), mid(elbow, wrist), mid(wrist, tip)

    def torque(pivot, masses):
        return sum(m * g * (c[0] - pivot[0]) for c, m in masses)

    upper, fore, hand = LINK_MASS["upper"], LINK_MASS["fore"], LINK_MASS["hand"]
    return {
        "shoulder": SAG_PER_NM * torque((0, 0), [(upper_c, upper), (fore_c, fore), (hand_c, hand)]),
        "elbow": SAG_PER_NM * torque(elbow, [(fore_c, fore), (hand_c, hand)]),
        "wrist_angle": SAG_PER_NM * torque(wrist, [(hand_c, hand)]),
    }


class SimServos:
    """Joint positions advancing under a trapezoidal profile, in real time."""

    def __init__(self, log_path: str | None, rate: float = 100.0) -> None:
        self.lock = threading.Lock()
        self.q = dict(SLEEP_POSE)
        self.v = {j: 0.0 for j in JOINTS}
        self.goal = dict(SLEEP_POSE)
        self.torque = False
        self.v_max = 60 * VELOCITY_UNIT
        self.a_max = 20 * ACCEL_UNIT
        self.rate = rate
        self.log = open(log_path, "w", encoding="utf-8") if log_path else None
        self._stop = False
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _loop(self) -> None:
        dt = 1.0 / self.rate
        last_log = 0.0
        while not self._stop:
            with self.lock:
                if self.torque:
                    sag = gravity_sag(self.q)
                    for j in JOINTS:
                        if j == "gripper":
                            continue
                        target = self.goal[j] + sag.get(j, 0.0)
                        err = target - self.q[j]
                        # Speed that still stops in time, capped by the profile.
                        v_want = math.copysign(min(self.v_max, math.sqrt(2 * self.a_max * abs(err))), err)
                        dv = max(-self.a_max * dt, min(self.a_max * dt, v_want - self.v[j]))
                        self.v[j] += dv
                        if abs(err) < 1e-4 and abs(self.v[j]) < 1e-3:
                            self.v[j] = 0.0
                        self.q[j] += self.v[j] * dt
                now = time.time()
                if self.log and now - last_log >= 1 / 60:
                    last_log = now
                    self.log.write(json.dumps({"t": round(now, 4),
                                               "q": {j: round(v, 5) for j, v in self.q.items()},
                                               "goal": {j: round(v, 5) for j, v in self.goal.items()},
                                               "torque": self.torque}) + "\n")
            time.sleep(dt)

    def stop(self) -> None:
        self._stop = True
        self.thread.join(timeout=1)
        if self.log:
            self.log.close()


def make_sim_arm(hardware, arm_mod, limits, servos: SimServos):
    """An `Arm` whose bus is the simulation. Everything else is inherited."""

    class FakePort:
        port, baud = "sim://rx200", 1_000_000

        def close(self) -> None:
            pass

    class SimArm(hardware.Arm):
        def read_positions(self):
            with servos.lock:
                # Encoder resolution: one tick is 0.0015 rad.
                out = {j: round(servos.q[j] / arm_mod.RADIANS_PER_TICK) * arm_mod.RADIANS_PER_TICK
                       for j in self.states}
            for j, value in out.items():
                self.states[j].present = value
            return out

        def read_loads(self):
            with servos.lock:
                sag = gravity_sag(servos.q)
            return {j: max(-100.0, min(100.0, 500 * sag.get(j, 0.0))) for j in ("waist", "shoulder",
                                                                                  "elbow", "wrist_angle",
                                                                                  "wrist_rotate")}

        def set_profile(self, velocity, acceleration):
            with servos.lock:
                servos.v_max = (velocity or 1000) * VELOCITY_UNIT
                servos.a_max = (acceleration or 1000) * ACCEL_UNIT

        def enable_torque(self, enable=True):
            with servos.lock:
                servos.torque = enable
            self._torque_enabled = enable

        def read_torque(self):
            return {j: servos.torque for j in self.states}

        def write_goals(self, goals):
            commanded = self.plan_goals(goals)
            with servos.lock:
                servos.goal.update(commanded)
            return commanded

        def close(self):
            pass

    arm = SimArm(bus=None, port=FakePort())
    for servo in arm_mod.RX200_JOINTS:
        state = hardware.ServoState(servo=servo, model_name="sim-XL430", firmware=0,
                                    operating_mode=(hardware.dxl.MODE_POSITION if servo.commandable
                                                    else hardware.dxl.MODE_PWM),
                                    hardware_error=0, firmware_limit=limits.get(servo.joint),
                                    present=SLEEP_POSE[servo.joint])
        arm.states[servo.joint] = state
        if servo.joint in limits:
            arm.limits[servo.joint] = limits[servo.joint]
    return arm


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--driver", required=True, help="the course rx200_driver folder (has Makefile, urdf/)")
    parser.add_argument("--log", help="write the simulated arm's state here as JSON lines")
    parser.add_argument("--port", type=int, default=9095, help="rosbridge port of the P3 runtime")
    parser.add_argument("--duration", type=float, default=0, help="stop after this many seconds (0 = Ctrl-C)")
    options = parser.parse_args(argv)

    root = Path(options.driver).resolve()
    sys.path.insert(0, str(root))
    from rx200_driver import arm as arm_mod
    from rx200_driver import driver as drv
    from rx200_driver import hardware

    urdf_text = (root / "urdf" / "rx200.urdf").read_text(encoding="utf-8")
    limits = drv.urdf_limits(urdf_text)
    servos = SimServos(options.log)

    # Exactly what `make arm` passes, minus the serial port.
    config = drv.DriverConfig(port=options.port, source="trajectory", enable_torque=True, verbose=False)
    bridge = drv.connect(config)
    arm = make_sim_arm(hardware, arm_mod, limits, servos)
    driver = drv.Driver(arm, bridge, config)
    if options.duration:
        threading.Timer(options.duration, driver.request_stop).start()
    try:
        drv._report(arm, config)
        version = drv.load_description(bridge, urdf_text)
        print(f"loaded rx200.urdf as robot_description version {version}", flush=True)
        driver.prepare_arm()
        import signal
        signal.signal(signal.SIGINT, driver.request_stop)
        signal.signal(signal.SIGTERM, driver.request_stop)
        return driver.run()
    finally:
        bridge.close()
        servos.stop()


if __name__ == "__main__":
    os.environ.setdefault("PYTHONUNBUFFERED", "1")
    raise SystemExit(main())
