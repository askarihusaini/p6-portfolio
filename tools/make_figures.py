#!/usr/bin/env python3
"""Generate the portfolio's figures by running the real Project 1-4 code.

Every number drawn here comes out of the project code itself:

  P1  starts the P1 runtime, publishes a map on /map, calls /plan_path.
  P2  imports P2's integrators and arm dynamics and steps a double pendulum.
  P3  starts the P3 runtime, loads the RX200 URDF, publishes /joint_states,
      reads every link's world pose back off /xform_world.
  P4  starts the P4 runtime, loads the RX200 URDF, calls /ik/solve_robot with
      a growing max_iterations to record the error after each step.

Runtimes are talked to only over the public TCP/JSON bridge on 127.0.0.1:9095,
the same way the course grader does. Run from anywhere:

    python3 tools/make_figures.py            # all figures
    python3 tools/make_figures.py p2 p4      # just some

Output: docs/assets/figures/*.svg
"""

import json
import math
import socket
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
COURSE = REPO.parent
OUT = REPO / "docs" / "assets" / "figures"
RX200_URDF = REPO / "p6_starter" / "rx200_driver" / "rx200_driver" / "urdf" / "rx200.urdf"

# Chart palette (dataviz reference palette, light mode, slots 1-4) and inks.
BLUE, ORANGE, AQUA, YELLOW = "#257de0", "#f47230", "#00b894", "#f2a600"
INK, INK_2, GRID, SURFACE = "#1d1d1f", "#6b6b70", "#e4e4e7", "#ffffff"
FONT = "font-family=\"Inter, -apple-system, Segoe UI, Helvetica, Arial, sans-serif\""


# --------------------------------------------------------------- bridge client


class Bridge:
    """A minimal client of the course rosbridge protocol (newline JSON over TCP)."""

    def __init__(self, port=9095):
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=30)
        self.file = self.sock.makefile("r", encoding="utf-8", newline="\n")
        self.next_id = 0

    def send(self, message):
        self.sock.sendall((json.dumps(message) + "\n").encode("utf-8"))

    def read(self):
        line = self.file.readline()
        if not line:
            raise ConnectionError("bridge closed the connection")
        return json.loads(line)

    def call(self, service, args):
        self.next_id += 1
        call_id = f"fig-{self.next_id}"
        self.send({"op": "call_service", "service": service, "id": call_id, "args": args})
        while True:
            reply = self.read()
            if reply.get("op") == "service_response" and reply.get("id") == call_id:
                return reply

    def close(self):
        self.sock.close()


class Runtime:
    """Start a project's `python3 -m src.main` and wait for its gateway."""

    def __init__(self, project_dir):
        self.project_dir = project_dir
        self.process = None

    def __enter__(self):
        self.process = subprocess.Popen(
            [sys.executable, "-m", "src.main"],
            cwd=self.project_dir,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.time() + 10
        while time.time() < deadline:
            try:
                socket.create_connection(("127.0.0.1", 9095), timeout=0.5).close()
                time.sleep(0.5)  # let the nodes register their services
                return self
            except OSError:
                time.sleep(0.1)
        self.process.kill()
        raise RuntimeError(f"{self.project_dir.name}: gateway never came up on 9095")

    def __exit__(self, *exc):
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()


def load_robot(bridge, urdf_text):
    reply = bridge.call("/param_server/set_param", {"name": "robot_description", "value": urdf_text})
    if not reply.get("result"):
        raise RuntimeError(f"set_param failed: {reply}")
    time.sleep(0.5)


# --------------------------------------------------------------- svg helpers


class Svg:
    def __init__(self, width, height, title):
        self.width = width
        self.height = height
        self.parts = [
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
            f'width="{width}" height="{height}" role="img" aria-label="{title}">',
            f"<title>{title}</title>",
            f'<rect width="{width}" height="{height}" fill="{SURFACE}"/>',
        ]

    def add(self, fragment):
        self.parts.append(fragment)

    def text(self, x, y, s, size=13, color=INK, anchor="start", weight=400):
        self.add(
            f'<text x="{x:.1f}" y="{y:.1f}" {FONT} font-size="{size}" fill="{color}" '
            f'text-anchor="{anchor}" font-weight="{weight}">{s}</text>'
        )

    def line(self, x1, y1, x2, y2, color=GRID, width=1):
        self.add(
            f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
            f'stroke="{color}" stroke-width="{width}"/>'
        )

    def polyline(self, points, color, width=2, opacity=1.0, dash=None):
        coords = " ".join(f"{x:.1f},{y:.1f}" for x, y in points)
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(
            f'<polyline points="{coords}" fill="none" stroke="{color}" stroke-width="{width}" '
            f'stroke-linejoin="round" stroke-linecap="round" opacity="{opacity}"{dash_attr}/>'
        )

    def circle(self, x, y, r, fill, stroke=SURFACE, stroke_width=2):
        self.add(
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{fill}" '
            f'stroke="{stroke}" stroke-width="{stroke_width}"/>'
        )

    def save(self, name):
        OUT.mkdir(parents=True, exist_ok=True)
        path = OUT / name
        path.write_text("\n".join(self.parts + ["</svg>"]) + "\n", encoding="utf-8")
        print(f"wrote {path.relative_to(REPO)}")


def line_chart(svg, box, series, x_range, y_range, x_label, y_label, x_ticks, y_ticks,
               y_format=str, log_y=False):
    """Draw recessive axes and one 2px line per series, direct-labelled at the right end."""
    left, top, right, bottom = box
    x0, x1 = x_range
    y0, y1 = y_range

    def sy_value(v):
        return math.log10(v) if log_y else v

    def sx(x):
        return left + (x - x0) / (x1 - x0) * (right - left)

    def sy(y):
        a, b = sy_value(y0), sy_value(y1)
        return bottom - (sy_value(y) - a) / (b - a) * (bottom - top)

    for tick in y_ticks:
        svg.line(left, sy(tick), right, sy(tick))
        svg.text(left - 8, sy(tick) + 4, y_format(tick), size=11, color=INK_2, anchor="end")
    for tick in x_ticks:
        svg.text(sx(tick), bottom + 18, f"{tick:g}", size=11, color=INK_2, anchor="middle")
    svg.line(left, bottom, right, bottom, color=INK_2)
    svg.text((left + right) / 2, bottom + 38, x_label, size=12, color=INK_2, anchor="middle")
    svg.add(
        f'<text transform="translate({left - 52},{(top + bottom) / 2}) rotate(-90)" {FONT} '
        f'font-size="12" fill="{INK_2}" text-anchor="middle">{y_label}</text>'
    )

    labels = []
    for name, color, points in series:
        clipped = [(x, min(max(y, y0), y1)) for x, y in points]
        svg.polyline([(sx(x), sy(y)) for x, y in clipped], color)
        labels.append([sy(clipped[-1][1]), name, color])
    labels.sort()  # top to bottom, then push each label below the one above it
    for i in range(1, len(labels)):
        labels[i][0] = max(labels[i][0], labels[i - 1][0] + 17)
    for end_y, name, color in labels:
        svg.circle(right + 8, end_y - 4, 4, color, stroke_width=0)
        svg.text(right + 16, end_y, name, size=12)


# --------------------------------------------------------------- P1: A*


def warehouse_map():
    """A 40x26 grid at 0.1 m: wall-to-wall shelving rows, one cross-aisle, a few crates.

    The shelves touch the west wall and stop short of the east wall, so getting from
    one aisle to the next means either the cross-aisle or the long way round the east end.
    """
    width, height = 40, 26
    blocked = set()
    for row_start in (5, 12, 19):
        for x in range(0, 33):
            if x in (17, 18):  # the cross-aisle
                continue
            for y in range(row_start, row_start + 2):
                blocked.add((x, y))
    crates = [(9, 8), (9, 9), (10, 9), (25, 15), (25, 16), (26, 16), (6, 22), (6, 23),
              (30, 2), (31, 2), (30, 3), (36, 9), (37, 9), (36, 10)]
    blocked.update(crates)
    data = [100 if (x, y) in blocked else 0 for y in range(height) for x in range(width)]
    return {
        "header": {"frame_id": "map"},
        "info": {
            "resolution": 0.1, "width": width, "height": height,
            "origin": {"position": {"x": 0.0, "y": 0.0, "z": 0.0},
                       "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}},
        },
        "data": data,
    }


def pose(x, y):
    return {"header": {"frame_id": "map"},
            "pose": {"position": {"x": x, "y": y, "z": 0.0},
                     "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}}}


def plan(bridge, grid, start, goal):
    bridge.send({"op": "advertise", "topic": "/map", "type": "nav_msgs/OccupancyGrid"})
    bridge.send({"op": "publish", "topic": "/map", "msg": grid})
    time.sleep(0.5)
    reply = bridge.call("/plan_path", {"start": pose(*start), "goal": pose(*goal), "tolerance": 0.0})
    if not reply.get("result"):
        raise RuntimeError(f"/plan_path failed: {reply}")
    return [(p["pose"]["position"]["x"], p["pose"]["position"]["y"]) for p in reply["values"]["plan"]["poses"]]


def draw_grid_path(grid, path, name, title, cell_px):
    info = grid["info"]
    w, h, res = info["width"], info["height"], info["resolution"]
    ox, oy = info["origin"]["position"]["x"], info["origin"]["position"]["y"]
    pad = 16
    svg = Svg(w * cell_px + 2 * pad, h * cell_px + 2 * pad, title)

    def to_px(x, y):  # world -> svg, y up
        return pad + (x - ox) / res * cell_px, pad + (h - (y - oy) / res) * cell_px

    svg.add(f'<rect x="{pad}" y="{pad}" width="{w * cell_px}" height="{h * cell_px}" fill="#f6f6f7"/>')
    for cy in range(h):
        for cx in range(w):
            value = grid["data"][cy * w + cx]
            if value != 0:
                fill = "#3a3a40" if value > 0 else "#c8c8cc"
                svg.add(
                    f'<rect x="{pad + cx * cell_px + 1}" y="{pad + (h - 1 - cy) * cell_px + 1}" '
                    f'width="{cell_px - 2}" height="{cell_px - 2}" rx="2" fill="{fill}"/>'
                )
    points = [to_px(x, y) for x, y in path]
    svg.polyline(points, BLUE, width=max(3, cell_px // 5))
    svg.circle(*points[0], max(5, cell_px // 3), AQUA, stroke_width=2)
    svg.circle(*points[-1], max(5, cell_px // 3), ORANGE, stroke_width=2)
    svg.save(name)
    return len(path) - 1


def figure_p1():
    student_map = json.loads((COURSE / "p1-pathplanning" / "maps" / "student_map.json").read_text())
    with Runtime(COURSE / "p1-pathplanning"):
        bridge = Bridge()
        warehouse = warehouse_map()
        path = plan(bridge, warehouse, (0.15, 0.85), (0.25, 2.45))
        moves = draw_grid_path(warehouse, path, "p1-astar-warehouse.svg",
                               "A* path through a warehouse map", 18)
        print(f"  warehouse: {moves} moves")
        info = student_map["info"]
        ox, oy, res = info["origin"]["position"]["x"], info["origin"]["position"]["y"], info["resolution"]
        free = [(i % info["width"], i // info["width"]) for i, v in enumerate(student_map["data"]) if v == 0]
        start_cell, goal_cell = free[0], free[-1]
        start = (ox + (start_cell[0] + 0.5) * res, oy + (start_cell[1] + 0.5) * res)
        goal = (ox + (goal_cell[0] + 0.5) * res, oy + (goal_cell[1] + 0.5) * res)
        path = plan(bridge, student_map, start, goal)
        moves = draw_grid_path(student_map, path, "p1-astar-student-map.svg",
                               "A* path on my Project 1 map", 36)
        print(f"  student map: {moves} moves")
        bridge.close()


# --------------------------------------------------------------- P2: integrators


def figure_p2():
    sys.path.insert(0, str(COURSE / "p2-pendularm"))
    from src import arm_dynamics, integrators, kinematics  # noqa: E402  (P2's own code)

    model = arm_dynamics.ArmModel(masses=[1.0, 1.0], lengths=[1.0, 1.0], gravity=9.81)
    q0, qdot0 = [0.6, 1.9], [0.0, 0.0]  # released from rest, well off the hanging pose
    dt, duration = 0.01, 12.0
    steps = int(duration / dt)

    def accel(t, q, qdot):
        return arm_dynamics.forward_dynamics(model, q, qdot, [0.0, 0.0])

    e0 = arm_dynamics.total_energy(model, q0, qdot0)
    methods = [("Euler", BLUE, integrators.euler), ("Midpoint", ORANGE, integrators.midpoint),
               ("Verlet", AQUA, integrators.verlet), ("RK4", YELLOW, integrators.rk4)]
    drift_series = []
    tip_trace = []
    for name, color, step in methods:
        q, qdot, t = list(q0), list(qdot0), 0.0
        points = [(0.0, 0.0)]
        for i in range(steps):
            q, qdot = step(accel, t, q, qdot, dt)
            t += dt
            if i % 5 == 4:
                drift = arm_dynamics.total_energy(model, q, qdot) - e0
                points.append((t, drift))
            if name == "RK4":
                x, y, _ = kinematics.forward_kinematics(model.lengths, q)
                tip_trace.append((x, y))
        drift_series.append((name, color, points))
        print(f"  {name}: energy drift after {duration:g} s = {points[-1][1]:+.4f} J")

    svg = Svg(720, 360, "Energy drift of a free double pendulum under four integrators")
    line_chart(svg, (80, 24, 610, 300), drift_series, (0, duration), (-4, 24),
               "time (s)", "energy gained (J)", [0, 2, 4, 6, 8, 10, 12], [-4, 0, 4, 8, 12, 16, 20, 24],
               y_format=lambda v: f"{v:g}")
    svg.save("p2-energy-drift.svg")

    # The RK4 run's end-effector trace: chaotic, but energy-honest.
    size, scale = 360, 82
    svg = Svg(size, size, "End-effector trace of the double pendulum, RK4")
    cx, cy = size / 2, size / 2
    svg.add(f'<rect width="{size}" height="{size}" fill="#f6f6f7" rx="12"/>')
    svg.polyline([(cx + x * scale, cy - y * scale) for x, y in tip_trace], BLUE, width=1.2, opacity=0.75)
    x1, y1, _ = kinematics.forward_kinematics([1.0], q0[:1])
    x2, y2, _ = kinematics.forward_kinematics(model.lengths, q0)
    svg.polyline([(cx, cy), (cx + x1 * scale, cy - y1 * scale), (cx + x2 * scale, cy - y2 * scale)],
                 INK, width=4)
    svg.circle(cx, cy, 6, INK)
    svg.circle(cx + x1 * scale, cy - y1 * scale, 6, INK)
    svg.circle(cx + x2 * scale, cy - y2 * scale, 7, ORANGE)
    svg.save("p2-tip-trace.svg")


# --------------------------------------------------------------- P3: FK on the RX200


def urdf_tree(urdf_text):
    root = ET.fromstring(urdf_text)
    return [(j.find("parent").get("link"), j.find("child").get("link")) for j in root.findall("joint")]


def world_positions(bridge, joint_names, positions, stamp_sec):
    """Publish one /joint_states and return each link's world translation from /xform_world.

    The message carries a stamp of our own; we read /xform_world until a frame computed
    from it comes back, so a stale frame from the previous pose is never drawn.
    """
    stamp = {"sec": stamp_sec, "nanosec": 0}
    bridge.send({"op": "publish", "topic": "/joint_states",
                 "msg": {"header": {"stamp": stamp, "frame_id": ""},
                         "name": joint_names, "position": positions}})
    deadline = time.time() + 5
    while time.time() < deadline:
        message = bridge.read()
        if message.get("op") != "publish" or message.get("topic") != "/xform_world":
            continue
        transforms = message["msg"]["transforms"]
        if all(t["header"].get("stamp") == stamp for t in transforms):
            # column-major 4x4: the translation is m[12], m[13], m[14]
            return {t["child_frame_id"]: tuple(t["matrix"][12:15]) for t in transforms}
    raise RuntimeError("no /xform_world frame for this /joint_states within 5 s")


def project(point, yaw=-0.75, pitch=0.42):
    """A fixed oblique camera: rotate about z, then tilt, then drop depth."""
    x, y, z = point
    xr = x * math.cos(yaw) - y * math.sin(yaw)
    yr = x * math.sin(yaw) + y * math.cos(yaw)
    return xr, z * math.cos(pitch) + yr * math.sin(pitch)


def figure_p3():
    urdf_text = RX200_URDF.read_text()
    edges = urdf_tree(urdf_text)
    wave = json.loads((RX200_URDF.parent.parent / "fsm" / "rx200_wave.json").read_text())
    poses = [(s["name"], s["target"]["joint_names"], s["target"]["positions"]) for s in wave["states"]]
    with Runtime(COURSE / "p3-fk"):
        bridge = Bridge()
        load_robot(bridge, urdf_text)
        bridge.send({"op": "subscribe", "topic": "/xform_world", "type": "xform_world/MatrixTransformArray"})
        bridge.send({"op": "advertise", "topic": "/joint_states", "type": "sensor_msgs/JointState"})
        frames = [(name, world_positions(bridge, joints, q, 1000 + i))
                  for i, (name, joints, q) in enumerate(poses)]
        bridge.close()

    panel, gap, scale = 210, 10, 330
    svg = Svg(len(frames) * panel + (len(frames) - 1) * gap, 250,
              "RX200 world link poses from my forward kinematics, one per wave state")
    for i, (name, links) in enumerate(frames):
        ox = i * (panel + gap)
        svg.add(f'<rect x="{ox}" y="0" width="{panel}" height="250" rx="12" fill="#f6f6f7"/>')
        base_x, base_y = ox + panel / 2, 205
        svg.line(ox + 24, base_y, ox + panel - 24, base_y, color="#cfcfd4", width=2)

        def px(link):
            u, v = project(links[link])
            return base_x + u * scale, base_y - v * scale

        for parent, child in edges:
            if parent in links and child in links:
                svg.polyline([px(parent), px(child)], INK, width=5)
        for link in links:
            svg.circle(*px(link), 3.5, BLUE, stroke_width=1.5)
        if "rx200/ee_gripper_link" in links:
            svg.circle(*px("rx200/ee_gripper_link"), 6, ORANGE)
        svg.text(ox + 16, 28, name.replace("_", " "), size=13, weight=600)
    svg.save("p3-rx200-wave.svg")


# --------------------------------------------------------------- P4: IK convergence


def figure_p4():
    urdf_text = RX200_URDF.read_text()
    joints = ["waist", "shoulder", "elbow", "wrist_angle", "wrist_rotate"]
    start = {"name": joints, "position": [0.0, 0.05, -0.15, 0.2, 0.0]}
    target = {"position": {"x": 0.22, "y": 0.18, "z": 0.16},
              "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}}
    methods = [
        ("Jacobian transpose", BLUE, "JacobianTranspose", 0.0, 1.0),
        ("Pseudoinverse", ORANGE, "JacobianPseudoinverse", 0.0, 0.5),
        ("Damped least squares", AQUA, "JacobianPseudoinverse", 0.05, 0.5),
    ]
    budget = 60
    series = []
    with Runtime(COURSE / "p4-ik"):
        bridge = Bridge()
        load_robot(bridge, urdf_text)
        for name, color, method, damping, alpha in methods:
            points = []
            for k in range(1, budget + 1):
                reply = bridge.call("/ik/solve_robot", {
                    "joint_state": start, "endeffector_frame": "rx200/ee_gripper_link",
                    "endeffector_pose": target, "ik_position_only": True, "method": method,
                    "step_length": alpha, "damping": damping,
                    "position_tolerance": 1e-9, "orientation_tolerance": 0.01, "max_iterations": k,
                })
                if "final_error" not in reply.get("values", {}):
                    raise RuntimeError(f"/ik/solve_robot failed: {reply}")
                points.append((k, max(reply["values"]["final_error"]["position"], 1e-6)))
            series.append((name, color, points))
            print(f"  {name}: error after {budget} steps = {points[-1][1]:.2e} m")
        bridge.close()

    svg = Svg(720, 360, "IK position error per iteration on the RX200, three step rules")
    line_chart(svg, (80, 24, 560, 300), series, (1, budget), (1e-6, 1.0),
               "iteration", "position error (m, log)", [1, 10, 20, 30, 40, 50, 60],
               [1e-6, 1e-4, 1e-2, 1.0], y_format=lambda v: f"1e{int(round(math.log10(v)))}"
               if v < 1 else "1", log_y=True)
    svg.save("p4-ik-convergence.svg")


FIGURES = {"p1": figure_p1, "p2": figure_p2, "p3": figure_p3, "p4": figure_p4}

if __name__ == "__main__":
    for key in sys.argv[1:] or FIGURES:
        print(f"[{key}]")
        FIGURES[key]()
