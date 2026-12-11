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

## Videos

Put compressed MP4s (H.264, 1080p or smaller, under ~50 MB each) in `docs/assets/video/` and
replace the matching `video placeholder` figure in `docs/index.html`.
