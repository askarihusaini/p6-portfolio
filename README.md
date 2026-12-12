# Robotics portfolio (EECS 367 Project 6)

The site is in `docs/` and is served by GitHub Pages (Settings → Pages → Deploy from branch →
`main`, folder `/docs`). It is plain HTML and CSS with no build step: open `docs/index.html` in a
browser to preview it.

## Figures

`docs/assets/figures/*.svg` come from running the real Project 1–4 code:

```bash
python3 tools/make_figures.py          # all of them
python3 tools/make_figures.py p1 p3    # some of them
```

The script expects the projects next to this repo (`../p1-pathplanning`, `../p2-pendularm`,
`../p3-fk`, `../p4-ik`) and the RX200 URDF from the course starter in `p6_starter/`. It starts
each runtime and talks to it only over the bridge on `127.0.0.1:9095`, so nothing else may be
using that port while it runs.

## Videos (simulated hardware)

The robots weren't available, so `docs/assets/video/*.mp4` are **simulations**, and each frame says so.
They are rendered from logged runs of the real project code. Only the hardware is replaced:

| Video | What runs for real | What is simulated |
| --- | --- | --- |
| `p1-mbot-sim` | P1 runtime (A* `/plan_path`), `p1-pathplanning/tools/mbot/mbot_navigate.py` | the MBot Omni behind the MBot Bridge websocket (`tools/sim/sim_mbot_bridge.py`) |
| `p3-rx200-sim` | P3 `make arm` (FSM, FK), the course's `rx200_driver` control loop | the DYNAMIXEL servos under the driver (`tools/sim/sim_rx200.py`) |
| `p4-rx200-ik-sim` | P4 `make ik-server`, `p4-ik/tools/ik_arm_demo.py`, P3 FK, the course driver | the same simulated servos |

```bash
python3 tools/sim/record.py mbot     # or arm, ik: runs the stack, logs to tools/sim/runs/
cd tools/sim/render && npm install   # three.js, playwright-core, ffmpeg-static
node render.js p1                    # or p3, p4: writes docs/assets/video/<name>.mp4 and a poster .jpg
node render.js p3 --still 12         # one frame, for checking the framing
```

The renderer replays the logs in three.js in headless Chromium, one frame at a time. It needs the
course starter in `p6_starter/` for the RX200 URDF and the MBot `omni.glb` model. The RX200 meshes
in `tools/sim/render/meshes/rx200/` come from Trossen Robotics' `interbotix_ros_manipulators`
(BSD-3-Clause, license included).

The servo model has two parts. Each joint follows the servo's trapezoidal profile, and a
gravity-loaded joint parks a few hundredths of a radian short of its goal, as the course's driver
README describes for the real arm. That sag is why the IK corners miss downward by a few millimetres.

For real footage, put compressed MP4s (H.264, 1080p or smaller, under ~50 MB each) in
`docs/assets/video/` and point the matching `<video>` in `docs/index.html` at them.

## Pitch video

`tools/pitch/` renders the Lantern pitch as a captioned video from the same script it shows on
screen. `PITCH_SCRIPT.md` has the lines with timecodes and the steps for recording a voice track that
lines up with the video by itself (`pitch.html?record`).

```bash
node tools/pitch/render_pitch.js                        # docs/assets/video/pitch-captioned.mp4, PITCH_SCRIPT.md
node tools/pitch/render_pitch.js --mux pitch-voice.webm # docs/assets/video/pitch.mp4 with the voice track
```

After muxing, point the pitch `<video>` in `docs/index.html` at `pitch.mp4`.
