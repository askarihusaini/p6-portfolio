# Lab-day runbook

Everything has been rehearsed in simulation. What remains is real hardware. Paths assume
`~/eecs367/`, and each block is one terminal in WSL.

## Before the lab

Rehearse once at home, with no hardware:

```bash
# FSM on a simulated RX200
cd ~/eecs367/p3-fk && make demo                                        # A
cd ~/eecs367/p3-fk && make visualizer                                  # B, then open http://127.0.0.1:8765/?watch
cd ~/eecs367/p3-fk && python3 tools/fsm_deploy.py fsm/rx200_survey.json \
    --urdf ../p6-portfolio/p6_starter/rx200_driver/rx200_driver/urdf/rx200.urdf   # C
python3 tools/fsm_deploy.py --home && python3 tools/fsm_deploy.py --stop          # C: park, then stop

# IK square on the same simulated arm (leave A and B running)
cd ~/eecs367/p4-ik && make ik-server                                   # D
cd ~/eecs367/p4-ik && python3 tools/ik_arm_demo.py --loops 1           # C

# MBot against the fake bridge (stop A first: P1 also uses 9095)
cd ~/eecs367/p1-pathplanning && make run                               # A
cd ~/eecs367/p1-pathplanning && python3 tools/mbot/fake_mbot_bridge.py # D
cd ~/eecs367/p1-pathplanning && python3 tools/mbot/mbot_navigate.py --host 127.0.0.1 --goal 1.4 0.9   # C
```

## RX200: P3 choreography, then P4 IK

**Setup**

1. Turn on the 12 V supply and plug the U2D2 into USB.
2. In an **Administrator** PowerShell, run `usbipd list`, then `usbipd attach --wsl --busid <BUSID>`
   (find the FTDI 0403:6014 in the list). Repeat this after every replug.
3. In WSL: `cd ~/eecs367/p6-portfolio/p6_starter/rx200_driver/rx200_driver && make scan`.
   You should see 7 servos.

**P3: the choreography** (keep a hand near the 12 V switch)

```bash
cd ~/eecs367/p3-fk && make arm                                         # A: P3 + FSM, no joint_state_publisher
cd ~/eecs367/p6-portfolio/p6_starter/rx200_driver/rx200_driver
python3 tools/drive.py --source trajectory --dry-run --verbose         # B: check first. Ctrl-C when it looks sane
make arm                                                               # B: for real. It loads the URDF and lifts out of the cradle
cd ~/eecs367/p3-fk && make visualizer                                  # C: open http://127.0.0.1:8765/?watch
cd ~/eecs367/p3-fk && python3 tools/fsm_deploy.py fsm/rx200_survey.json   # D: start the routine
python3 tools/fsm_deploy.py --home                                     # D: park in the home pose
python3 tools/fsm_deploy.py --stop                                     # D: stop the FSM (needed before the IK demo)
```

`fsm/rx200_wave.json` from the driver kit also works, if you want the course's wave:
`python3 tools/fsm_deploy.py ../p6-portfolio/p6_starter/rx200_driver/rx200_driver/fsm/rx200_wave.json`.

**P4: the IK square** (leave A, B and C running, with the FSM stopped)

```bash
cd ~/eecs367/p4-ik && make ik-server                                   # E: P4 on port 9096
cd ~/eecs367/p4-ik && python3 tools/ik_arm_demo.py --dry-run --loops 1 # D: joint angles only, nothing moves
cd ~/eecs367/p4-ik && python3 tools/ik_arm_demo.py                     # D: the arm traces a 10 cm square
```

At each corner the script prints how far the gripper is from the target. The gripper position
comes from **P3's FK of the measured arm**, so that number closes the loop through both projects.
Save that output for the page.

If the square looks too small or the arm is cramped, try `--size 0.14` or
`--center 0.28 0 0.18`, and run `--dry-run` first.

**Ending the session:** run `fsm_deploy.py --home` (or wait for the IK demo to end), then Ctrl-C the
driver. Ctrl-C does **not** cut torque, because cutting torque drops the arm. **Support the arm**, then run
`python3 tools/relax.py --yes` from the driver folder and lower it into the cradle.

**Record:**
- **P3 video:** the arm doing `rx200_survey`, with the `?watch` viewer on screen. Either film both
  together, or screen-record with Win+Alt+R and film the arm separately.
- **P4 video:** the arm tracing the square, plus a screenshot of the corner-miss output.

## MBot Omni: P1 navigation

1. On the MBot, SLAM and the MBot Bridge (port 5005) must be running. Drive it around to build a
   map, then note its IP address.
2. Run these in WSL:

```bash
cd ~/eecs367/p1-pathplanning && make run                               # A
cd ~/eecs367/p1-pathplanning
python3 tools/mbot/mbot_navigate.py --host <MBOT_IP> --show-map        # B: check the cell convention
python3 tools/mbot/mbot_navigate.py --host <MBOT_IP> --goal-relative 1.5 0.5 --dry-run   # B: plan only, open mbot_plan.svg
python3 tools/mbot/mbot_navigate.py --host <MBOT_IP> --goal-relative 1.5 0.5             # B: drive (Ctrl-C stops)
```

- **`--show-map`:** expect many *negative* cells (free), positive cells along walls, and zero for
  unexplored space. If the signs are reversed, tell Claude: it's one option.
- **If the robot clips obstacles,** raise `--inflate` (default 0.15 m). **If it says no path in a
  tight space,** lower it to 0.10.
- **If the robot jerks or ignores the path,** try `--raw` to send every cell centre.

**Record:** the robot driving a route around an obstacle, filmed from above if you can, plus
`mbot_plan.svg` for the page.

## Pitch (extra credit)

About two minutes on a phone is fine. Cover three things: the opportunity, the planned result, and
how you'd measure the return. Keep it high level.

## Getting videos onto the page

Copy the raw files somewhere in WSL (for example `~/eecs367/p6-portfolio/raw/`; that folder
is gitignored) and Claude will trim, compress and embed them.
