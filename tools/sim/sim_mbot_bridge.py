#!/usr/bin/env python3
"""A simulated MBot Omni behind the MBot Bridge websocket protocol.

My P1 client (`p1-pathplanning/tools/mbot/mbot_navigate.py`) cannot tell this
from the robot: it serves SLAM_MAP and SLAM_POSE on ws://127.0.0.1:5005 and
follows CONTROLLER_PATH, exactly as `p6_starter/bridges/mbot_websocket_spec.md`
describes. What it adds over P1's own fake bridge:

* a lab-sized map with a few rooms, so a plan has to go somewhere;
* a holonomic robot with velocity and acceleration limits, following the
  path with a lookahead carrot and slowing into the goal, rather than
  teleporting along it at constant speed;
* a log of the ground-truth pose (JSON lines) for the renderer.

    python3 tools/sim/sim_mbot_bridge.py --log tools/sim/runs/p1_mbot.jsonl
"""

import argparse
import base64
import json
import math
import random
import socket
import sys
import threading
import time
from pathlib import Path

WIDTH, HEIGHT, RESOLUTION = 130, 100, 0.05      # 6.5 m x 5 m of grid
ORIGIN_X, ORIGIN_Y = -3.25, -2.5

V_MAX, A_MAX, LOOKAHEAD = 0.40, 0.6, 0.22        # m/s, m/s^2, m

# Rectangles of occupied space, in metres: (x0, y0, x1, y1). Everything else
# inside the room is free; outside it is unknown, as an unexplored SLAM map.
ROOM = (-3.0, -2.25, 3.0, 2.25)
OBSTACLES = [
    (-0.95, -2.25, -0.85, 0.75),     # divider wall, open at the top
    (0.90, -0.70, 2.10, -0.10),      # lab bench
    (1.55, 1.05, 2.30, 1.45),        # cart
    (-2.45, 1.35, -1.55, 2.25),      # shelf against the north wall
    (-2.30, -1.10, -1.80, -0.60),    # box
    (0.05, 0.85, 0.45, 1.25),        # chair
]
WALL = 0.10


def classify(x, y, rng):
    x0, y0, x1, y1 = ROOM
    if not (x0 - WALL < x < x1 + WALL and y0 - WALL < y < y1 + WALL):
        return 0
    if not (x0 < x < x1 and y0 < y < y1):
        return 100
    for ox0, oy0, ox1, oy1 in OBSTACLES:
        if ox0 < x < ox1 and oy0 < y < oy1:
            return 100
    # SLAM log-odds are not uniform: free space reads somewhere well below 0.
    return -rng.randint(60, 127)


def room_cells():
    rng = random.Random(367)
    cells = []
    for row in range(HEIGHT):
        for col in range(WIDTH):
            x = ORIGIN_X + (col + 0.5) * RESOLUTION
            y = ORIGIN_Y + (row + 0.5) * RESOLUTION
            cells.append(classify(x, y, rng))
    return bytes(v & 0xFF for v in cells)


class Robot:
    def __init__(self, x, y, theta, log):
        self.lock = threading.Lock()
        self.x, self.y, self.theta = x, y, theta
        self.vx = self.vy = 0.0
        self.path, self.log = [], log

    def event(self, **fields):
        if self.log:
            self.log.write(json.dumps({"t": round(time.time(), 4), **fields}) + "\n")
            self.log.flush()

    def follow(self, waypoints):
        with self.lock:
            points = [(p["x"], p["y"]) for p in waypoints]
            self.event(event="path", path=[[round(x, 4), round(y, 4)] for x, y in points])
            path = [(self.x, self.y)]                   # polyline starting where we are
            for point in points:
                if math.dist(point, path[-1]) > 1e-3:
                    path.append(point)
            self.path = path if len(path) > 1 else []
            self.segment = 0

    def stop(self):
        with self.lock:
            self.path = []
            self.event(event="stop")

    def _track(self):
        """Carrot LOOKAHEAD along the path from our projection, and distance left."""
        while True:
            a, b = self.path[self.segment], self.path[self.segment + 1]
            seg = math.dist(a, b)
            u = 0.0 if seg < 1e-9 else ((self.x - a[0]) * (b[0] - a[0]) + (self.y - a[1]) * (b[1] - a[1])) / seg ** 2
            if u >= 1.0 and self.segment + 2 < len(self.path):
                self.segment += 1
                continue
            u = max(0.0, min(1.0, u))
            break
        along = [(a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]))] + self.path[self.segment + 1:]
        left, budget, carrot = 0.0, LOOKAHEAD, along[-1]
        found = False
        for p, q in zip(along, along[1:]):
            d = math.dist(p, q)
            left += d
            if not found and d >= budget:
                carrot = (p[0] + (q[0] - p[0]) * budget / d, p[1] + (q[1] - p[1]) * budget / d)
                found = True
            elif not found:
                budget -= d
        return carrot, left + math.dist((self.x, self.y), along[0])

    def step(self, dt):
        with self.lock:
            want = (0.0, 0.0)
            if self.path:
                (cx, cy), remaining = self._track()
                if remaining < 0.005:
                    self.path = []
                else:
                    speed = min(V_MAX, math.sqrt(2 * A_MAX * 0.8 * remaining))
                    d = math.dist((self.x, self.y), (cx, cy))
                    if d > 1e-6:
                        want = ((cx - self.x) / d * speed, (cy - self.y) / d * speed)
            dvx, dvy = want[0] - self.vx, want[1] - self.vy
            dv = math.hypot(dvx, dvy)
            if dv > A_MAX * dt:
                dvx, dvy = dvx / dv * A_MAX * dt, dvy / dv * A_MAX * dt
            self.vx += dvx
            self.vy += dvy
            self.x += self.vx * dt
            self.y += self.vy * dt
            self.event(x=round(self.x, 5), y=round(self.y, 5), theta=round(self.theta, 5),
                       vx=round(self.vx, 4), vy=round(self.vy, 4))

    def pose(self):
        with self.lock:
            return {"utime": int(time.time() * 1e6), "x": self.x, "y": self.y, "theta": self.theta}


def serve_client(sock, robot, cells, WebSocket, WebSocketClosed):
    try:
        ws = WebSocket.accept(sock)
        while True:
            message = json.loads(ws.receive_text())
            kind, channel = message.get("type"), message.get("channel")
            if kind == "request" and channel == "SLAM_MAP":
                ws.send_text(json.dumps({"type": "response", "channel": channel, "dtype": "occupancy_grid_t",
                                         "data": {"utime": 0, "origin_x": ORIGIN_X, "origin_y": ORIGIN_Y,
                                                  "meters_per_cell": RESOLUTION, "width": WIDTH,
                                                  "height": HEIGHT, "num_cells": WIDTH * HEIGHT,
                                                  "cells": base64.b64encode(cells).decode("ascii")}}))
            elif kind == "request" and channel == "SLAM_POSE":
                ws.send_text(json.dumps({"type": "response", "channel": channel, "dtype": "pose2D_t",
                                         "data": robot.pose()}))
            elif kind == "publish" and channel == "CONTROLLER_PATH":
                path = message["data"]["path"]
                assert message["data"]["path_length"] == len(path), "path_length != len(path)"
                print(f"CONTROLLER_PATH: {len(path)} waypoints", flush=True)
                robot.follow(path)
            elif kind == "publish" and channel == "MBOT_VEL_CMD":
                robot.stop()
            else:
                ws.send_text(json.dumps({"type": "error", "data": f"No data on channel: {channel}"}))
    except (WebSocketClosed, ConnectionError, OSError):
        pass
    finally:
        sock.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=5005)
    parser.add_argument("--start", type=float, nargs=3, default=[-2.3, -1.7, math.pi / 2],
                        metavar=("X", "Y", "THETA"))
    parser.add_argument("--log", help="write ground-truth pose and received paths here")
    parser.add_argument("--p1", default=str(Path(__file__).resolve().parents[3] / "p1-pathplanning"),
                        help="the P1 repo, for its websocket module")
    options = parser.parse_args()
    sys.path.insert(0, str(Path(options.p1) / "tools" / "mbot"))
    from websocket import WebSocket, WebSocketClosed

    log = open(options.log, "w", encoding="utf-8") if options.log else None
    robot = Robot(*options.start, log)
    cells = room_cells()
    if log:
        robot.event(event="map", origin=[ORIGIN_X, ORIGIN_Y], resolution=RESOLUTION, width=WIDTH,
                    height=HEIGHT, room=ROOM, wall=WALL, obstacles=OBSTACLES,
                    cells=base64.b64encode(cells).decode("ascii"))

    def drive():
        dt = 1 / 60
        next_tick = time.monotonic()
        while True:
            robot.step(dt)
            next_tick += dt
            time.sleep(max(0.0, next_tick - time.monotonic()))
    threading.Thread(target=drive, daemon=True).start()

    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", options.port))
    server.listen()
    print(f"simulated MBot Omni on ws://127.0.0.1:{options.port}, robot at {options.start}", flush=True)
    try:
        while True:
            sock, _ = server.accept()
            threading.Thread(target=serve_client, args=(sock, robot, cells, WebSocket, WebSocketClosed),
                             daemon=True).start()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
