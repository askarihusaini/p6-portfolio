// Replays a logged simulation run (tools/sim/runs/) as a 3D scene, one frame
// per call to window.renderAt(t). render.js drives it from headless Chromium.
//
//   scene.html?run=p3   FSM choreography on the RX200 (P3 + course driver)
//   scene.html?run=p4   IK square on the RX200 (P4 + P3 FK + course driver)
//   scene.html?run=p1   A* navigation on the MBot Omni (P1 + MBot client)

import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const RUN = new URLSearchParams(location.search).get('run') || 'p3';
const W = 1280, H = 720;
const RUNS = '../runs/';
const DRIVER = '../../../p6_starter/rx200_driver/rx200_driver/';
const OMNI = '../../../p6_starter/bridges/omni.glb';
const ACCENT = 0x257de0, WARM = 0xf47230, INK3 = 0x8a8a91;

// ---------------------------------------------------------------- common

const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: true,
                                           preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf3f4f6);
const camera = new THREE.PerspectiveCamera(35, W / H, 0.01, 50);
// Shift the picture right so the subject clears the HUD on the left.
const shiftRight = (px) => camera.setViewOffset(W, H, -px, 0, W, H);
camera.up.set(0, 0, 1);

scene.add(new THREE.HemisphereLight(0xffffff, 0xb9bcc4, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 2) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);

async function jsonl(name) {
  const text = await (await fetch(RUNS + name)).text();
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Index of the last sample with s.t <= t (samples sorted by t).
function lastAt(samples, t) {
  let lo = 0, hi = samples.length - 1;
  if (!samples.length || samples[0].t > t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function fatLine(color, width, opts = {}) {
  const mat = new LineMaterial({ color, linewidth: width, worldUnits: false, transparent: true,
                                 opacity: opts.opacity ?? 1, dashed: !!opts.dashed,
                                 dashSize: opts.dashSize ?? 0.03, gapSize: opts.gapSize ?? 0.02,
                                 depthTest: opts.depthTest ?? true });
  mat.resolution.set(W, H);
  const line = new Line2(new LineGeometry(), mat);
  line.visible = false;
  line.renderOrder = opts.renderOrder ?? 1;
  line.setPoints = (pts) => {
    if (pts.length < 2) { line.visible = false; return; }
    const geo = new LineGeometry();
    geo.setPositions(pts.flatMap((p) => [p.x, p.y, p.z]));
    line.geometry.dispose();
    line.geometry = geo;
    if (opts.dashed) line.computeLineDistances();
    line.visible = true;
  };
  scene.add(line);
  return line;
}

function gridTexture(sizePx, cells, ink, paper) {
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  const g = c.getContext('2d');
  g.fillStyle = paper; g.fillRect(0, 0, sizePx, sizePx);
  g.strokeStyle = ink; g.lineWidth = 2;
  for (let i = 0; i <= cells; i++) {
    const p = (i / cells) * sizePx;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, sizePx); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(sizePx, p); g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ---------------------------------------------------------------- URDF

const stlCache = new Map();
async function loadSTL(url) {
  // STL carries one normal per face; crease them so curved parts read as smooth.
  if (!stlCache.has(url)) stlCache.set(url, new STLLoader().loadAsync(url).then((g) => {
    g.deleteAttribute('normal');
    return toCreasedNormals(mergeVertices(g, 1e-4), Math.PI / 6);
  }));
  return stlCache.get(url);
}

function originMatrix(el) {
  const o = el && el.querySelector(':scope > origin');
  const xyz = (o?.getAttribute('xyz') || '0 0 0').trim().split(/\s+/).map(Number);
  const rpy = (o?.getAttribute('rpy') || '0 0 0').trim().split(/\s+/).map(Number);
  const obj = new THREE.Object3D();
  obj.position.set(...xyz);
  obj.rotation.set(rpy[0], rpy[1], rpy[2], 'ZYX'); // URDF rpy = Rz(y) Ry(p) Rx(r)
  return obj;
}

async function loadURDF(text, material) {
  const xml = new DOMParser().parseFromString(text, 'text/xml');
  const links = {}, joints = {}, children = new Set();
  for (const l of xml.querySelectorAll('robot > link')) {
    const group = new THREE.Group();
    group.name = l.getAttribute('name');
    links[group.name] = group;
    for (const v of l.querySelectorAll(':scope > visual')) {
      const mesh = v.querySelector('geometry > mesh');
      if (!mesh) continue;
      const file = mesh.getAttribute('filename').split('/').pop();
      const scale = (mesh.getAttribute('scale') || '1 1 1').split(/\s+/).map(Number);
      const geo = await loadSTL('./meshes/rx200/' + file);
      const m = new THREE.Mesh(geo, material);
      m.castShadow = material.transparent !== true;
      m.receiveShadow = true;
      const o = originMatrix(v);
      m.position.copy(o.position);
      m.quaternion.copy(o.quaternion);
      m.scale.set(...scale);
      group.add(m);
    }
  }
  for (const j of xml.querySelectorAll('robot > joint')) {
    const parent = j.querySelector('parent').getAttribute('link');
    const child = j.querySelector('child').getAttribute('link');
    children.add(child);
    const frame = originMatrix(j);
    const mover = new THREE.Group();
    frame.add(mover);
    mover.add(links[child]);
    links[parent].add(frame);
    const axis = new THREE.Vector3(...(j.querySelector('axis')?.getAttribute('xyz') || '1 0 0')
      .trim().split(/\s+/).map(Number)).normalize();
    joints[j.getAttribute('name')] = { type: j.getAttribute('type'), axis, mover };
  }
  const root = Object.values(links).find((l) => !children.has(l.name));
  return {
    root, links, joints,
    set(name, value) {
      const j = joints[name];
      if (!j) return;
      if (j.type === 'prismatic') j.mover.position.copy(j.axis).multiplyScalar(value);
      else if (j.type !== 'fixed') j.mover.quaternion.setFromAxisAngle(j.axis, value);
    },
    setAll(q) { for (const [k, v] of Object.entries(q)) this.set(k, v); },
    tip(name = 'rx200/ee_gripper_link') {
      root.updateMatrixWorld(true);
      return new THREE.Vector3().setFromMatrixPosition(links[name].matrixWorld);
    },
  };
}

// ---------------------------------------------------------------- arm runs

const ARM_JOINTS = ['waist', 'shoulder', 'elbow', 'wrist_angle', 'wrist_rotate'];

async function setupArm() {
  const urdfText = await (await fetch(DRIVER + 'urdf/rx200.urdf')).text();
  const solid = new THREE.MeshStandardMaterial({ color: 0x303033, roughness: 0.42, metalness: 0.25 });
  // Pushed back in depth, so where the setpoint and the measured arm coincide the solid arm wins.
  const ghostMat = new THREE.MeshStandardMaterial({ color: ACCENT, roughness: 0.6, transparent: true,
                                                    opacity: 0.22, depthWrite: false, polygonOffset: true,
                                                    polygonOffsetFactor: 2, polygonOffsetUnits: 8 });
  const arm = await loadURDF(urdfText, solid);
  const ghost = await loadURDF(urdfText, ghostMat);
  scene.add(arm.root, ghost.root);
  ghost.root.traverse((o) => { o.renderOrder = 2; });
  for (const r of [arm, ghost]) { r.set('left_finger', 0.03); r.set('right_finger', -0.03); }

  // A table with a 5 cm grid, so the motion has a scale.
  const table = new THREE.Mesh(new THREE.BoxGeometry(3.0, 3.0, 0.04),
    new THREE.MeshStandardMaterial({ map: gridTexture(4096, 60, '#d7d9de', '#f7f7f5'), roughness: 0.9 }));
  table.material.map.repeat.set(1, 1);
  table.position.set(0.2, 0, -0.02);
  table.receiveShadow = true;
  scene.add(table);
  scene.fog = new THREE.Fog(0xf3f4f6, 1.8, 3.6);

  sun.position.set(0.9, -0.6, 1.6);
  sun.target.position.set(0.15, 0, 0);
  Object.assign(sun.shadow.camera, { left: -0.7, right: 0.7, top: 0.7, bottom: -0.7, near: 0.1, far: 4 });

  const log = await jsonl(`${RUN}_arm.jsonl`);
  const topics = await jsonl(`${RUN}_topics.jsonl`);
  const trajectories = topics.filter((m) => m.topic === '/joint_trajectory').map((m) => {
    const names = m.msg.joint_names, pos = m.msg.points[0].positions;
    return { t: m.t, q: Object.fromEntries(names.map((n, i) => [n, pos[i]])) };
  });
  const status = topics.filter((m) => m.topic === '/fsm/status').map((m) => ({ t: m.t, ...m.msg }));
  const t0 = log[0].t, t1 = log[log.length - 1].t;

  function qAt(t) {
    const i = lastAt(log, t);
    if (i < 0) return log[0].q;
    if (i >= log.length - 1) return log[log.length - 1].q;
    const a = log[i], b = log[i + 1], u = (t - a.t) / (b.t - a.t);
    return Object.fromEntries(Object.keys(a.q).map((k) => [k, a.q[k] + (b.q[k] - a.q[k]) * u]));
  }

  // The gripper's path through the whole run, for the trail.
  const tipPath = [];
  for (let t = t0; t <= t1; t += 1 / 30) { arm.setAll(qAt(t)); tipPath.push({ t, p: arm.tip() }); }

  const urdfDoc = new DOMParser().parseFromString(urdfText, 'text/xml');
  const limits = Object.fromEntries(ARM_JOINTS.map((n) => {
    const l = urdfDoc.querySelector(`joint[name="${n}"] > limit`);
    return [n, [Number(l.getAttribute('lower')), Number(l.getAttribute('upper'))]];
  }));

  return { arm, ghost, log, trajectories, status, t0, t1, qAt, tipPath, limits };
}

function jointBars(q, target, limits) {
  return ARM_JOINTS.map((n) => {
    const [lo, hi] = limits[n];
    const pct = (v) => `${(((v - lo) / (hi - lo)) * 100).toFixed(2)}%`;
    const g = target ? `<i class="g" style="left:${pct(target[n])}"></i>` : '';
    return `<div class="row"><span class="k">${n}</span><span>${fmt(q[n])} rad${
      target ? ` <span class="k">→ ${fmt(target[n])}</span>` : ''}</span></div>
      <div class="bar">${g}<i class="m" style="left:${pct(q[n])}"></i></div>`;
  }).join('');
}

async function runP3() {
  const S = await setupArm();
  $('kicker').textContent = 'Project 3 · Forward kinematics + finite-state machine';
  $('headline').textContent = 'Survey choreography on the RX200';
  $('pipe').innerHTML = '<b>fsm/rx200_survey.json</b> → my finite_state_machine → /joint_trajectory → ' +
    'course rx200_driver → <b>simulated servos</b> → measured /joint_states → back to the FSM';
  const stateNames = ['home', 'raise', 'look_left', 'nod_left', 'look_right', 'nod_right', 'twist', 'untwist', 'park'];
  const trail = fatLine(WARM, 3, { opacity: 0.9 });
  const EPS = 0.1;
  shiftRight(170);

  window.duration = S.t1 - S.t0;
  window.renderAt = (time) => {
    const t = S.t0 + time;
    const q = S.qAt(t);
    S.arm.setAll(q);
    const ti = lastAt(S.trajectories, t);
    const target = ti >= 0 ? S.trajectories[ti].q : null;
    S.ghost.root.visible = !!target;
    if (target) S.ghost.setAll(target);

    const from = Math.max(0, Math.floor(time * 30) - 90);
    trail.setPoints(S.tipPath.slice(from, Math.floor(time * 30) + 1).map((s) => s.p));

    const az = -0.75 + 0.35 * Math.sin(time / window.duration * Math.PI * 1.2);
    camera.position.set(0.1 + 1.35 * Math.cos(az), 1.35 * Math.sin(az), 0.62);
    camera.lookAt(0.1, 0, 0.22);

    const si = lastAt(S.status, t);
    const state = si >= 0 ? S.status[si].current_state : null;
    let arrival = '';
    if (target) {
      const err = Math.max(...ARM_JOINTS.map((n) => Math.abs(q[n] - target[n])));
      const ok = err <= EPS;
      arrival = `<div class="row"><span class="k">arrival test</span><span>max |error| ${err.toFixed(3)} ` +
        `${ok ? '≤' : '>'} ε ${EPS} <span class="chip ${ok ? 'ok' : 'wait'}">${ok ? 'arrived' : 'moving'}</span></span></div>`;
    }
    $('live').innerHTML = (state
      ? `<div class="row"><span class="k">FSM state</span><span class="chip">${state}</span></div>` +
        `<div class="states">${stateNames.map((s) => `<span class="${s === state ? 'on' : ''}">${s}</span>`).join('')}</div>`
      : `<div class="row"><span class="k">driver</span><span class="chip wait">lifting clear of the holder</span></div><div style="height:6px"></div>`) +
      arrival + `<div style="height:6px"></div>` + jointBars(q, target, S.limits) +
      `<div class="k" style="font-size:11.5px">black: measured (sim)  ·  blue: FSM setpoint (ghost arm)</div>`;
    $('clock').textContent = `t = ${time.toFixed(1)} s · real time`;
    renderer.render(scene, camera);
  };
}

async function runP4() {
  const S = await setupArm();
  $('kicker').textContent = 'Project 4 · Inverse kinematics';
  $('headline').textContent = 'Tracing a 10 cm square with damped least squares';
  $('pipe').innerHTML = 'ik_arm_demo → <b>/ik/solve_robot</b> (my P4 solver) → /joint_trajectory → ' +
    'course rx200_driver → <b>simulated servos</b>; the miss is measured with my P3 FK';
  const demoLog = await (await fetch(RUNS + 'p4_demo.log')).text();
  const summary = (demoLog.match(/corner miss: .*/) || [''])[0];

  // The commanded square (ik_arm_demo defaults: centre (0.25, 0, 0.15), side 0.10).
  const c = [0.25, 0, 0.15], h = 0.05;
  const square = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(([dx, dy]) => new THREE.Vector3(c[0] + dx, c[1] + dy, c[2]));
  fatLine(ACCENT, 2, { dashed: true, dashSize: 0.008, gapSize: 0.006, opacity: 0.85 }).setPoints(square);
  for (const p of square.slice(0, 4)) {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 16, 12), new THREE.MeshBasicMaterial({ color: ACCENT }));
    dot.position.copy(p);
    scene.add(dot);
  }
  const targetDot = new THREE.Mesh(new THREE.SphereGeometry(0.007, 20, 14),
    new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.55, depthTest: false }));
  targetDot.renderOrder = 5;
  scene.add(targetDot);
  const trail = fatLine(WARM, 3.5, { opacity: 0.95 });
  shiftRight(230);
  const firstSetpoint = S.trajectories.length ? S.trajectories[0].t : S.t0;

  // Distance from the gripper to the current IK target over the run, for the sparkline.
  const missSeries = [];
  for (let t = S.t0; t <= S.t1; t += 1 / 15) {
    const ti = lastAt(S.trajectories, t);
    if (ti < 0) continue;
    S.ghost.setAll(S.trajectories[ti].q);
    S.arm.setAll(S.qAt(t));
    missSeries.push({ t, d: S.ghost.tip().distanceTo(S.arm.tip()) * 1000 });
  }

  window.duration = S.t1 - S.t0;
  window.renderAt = (time) => {
    const t = S.t0 + time;
    const q = S.qAt(t);
    S.arm.setAll(q);
    const ti = lastAt(S.trajectories, t);
    const target = ti >= 0 ? S.trajectories[ti].q : null;
    S.ghost.root.visible = !!target;
    let goal = null;
    if (target) { S.ghost.setAll(target); goal = S.ghost.tip(); targetDot.position.copy(goal); }
    targetDot.visible = !!target;
    const tip = S.arm.tip();

    const start = Math.max(0, Math.floor((firstSetpoint - S.t0) * 30));
    trail.setPoints(S.tipPath.slice(start, Math.floor(time * 30) + 1).map((s) => s.p));

    const az = -0.95 + 0.3 * Math.sin(time / window.duration * Math.PI);
    camera.position.set(0.22 + 0.82 * Math.cos(az), 0.82 * Math.sin(az), 0.82);
    camera.lookAt(0.2, 0, 0.17);

    const miss = goal ? goal.distanceTo(tip) * 1000 : null;
    const n = ti + 1;
    $('live').innerHTML = target
      ? `<div class="row"><span class="k">waypoint</span><span><span class="chip">${n} of ${S.trajectories.length}</span></span></div>` +
        `<div class="row"><span class="k">IK target</span><span>(${fmt(goal.x, 3)}, ${fmt(goal.y, 3)}, ${fmt(goal.z, 3)}) m</span></div>` +
        `<div class="row"><span class="k">gripper (FK)</span><span>(${fmt(tip.x, 3)}, ${fmt(tip.y, 3)}, ${fmt(tip.z, 3)}) m</span></div>` +
        `<div class="row"><span class="k">distance to target</span><span>${miss.toFixed(1)} mm</span></div>` +
        `<canvas id="spark" width="330" height="54"></canvas>` +
        `<div class="k" style="font-size:11.5px;margin-top:4px">${time > window.duration - 2.5 && summary ? summary + ' (ik_arm_demo)' :
          'blue ghost: IK solution · orange: gripper path'}</div>`
      : `<div class="row"><span class="k">driver</span><span class="chip wait">lifting clear of the holder</span></div>` +
        jointBars(q, null, S.limits);
    const spark = $('spark');
    if (spark) {
      const g = spark.getContext('2d');
      const tMax = S.t1, tMin = firstSetpoint, yMax = 30;
      g.clearRect(0, 0, 330, 54);
      g.strokeStyle = '#e4e4e7'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, 53.5); g.lineTo(330, 53.5); g.stroke();
      g.fillStyle = '#8a8a91'; g.font = '10px "Ubuntu Sans Mono"'; g.fillText('30 mm', 2, 10);
      g.strokeStyle = '#257de0'; g.lineWidth = 1.5; g.beginPath();
      let first = true;
      for (const s of missSeries) {
        if (s.t > t) break;
        const x = ((s.t - tMin) / (tMax - tMin)) * 330, y = 53 - Math.min(s.d, yMax) / yMax * 50;
        if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
      }
      g.stroke();
    }
    $('clock').textContent = `t = ${time.toFixed(1)} s · real time`;
    renderer.render(scene, camera);
  };
}

// ---------------------------------------------------------------- MBot run

async function runP1() {
  $('kicker').textContent = 'Project 1 · Path planning';
  $('headline').textContent = 'A* navigation on the MBot Omni';
  $('pipe').innerHTML = 'SLAM_MAP → inflate 15 cm → <b>my A*</b> (P1 /plan_path) → line-of-sight shortcut → ' +
    'CONTROLLER_PATH → <b>simulated MBot</b>';
  const log = await jsonl('p1_mbot.jsonl');
  const map = log.find((e) => e.event === 'map');
  const poses = log.filter((e) => e.x !== undefined);
  const paths = log.filter((e) => e.event === 'path');
  const plans = [];
  for (let i = 0; i < paths.length; i++) plans.push(await (await fetch(RUNS + `p1_plan${i}.json`)).json());
  const [ox, oy] = map.origin, res = map.resolution, Wc = map.width, Hc = map.height;
  const raw = Uint8Array.from(atob(map.cells), (ch) => ch.charCodeAt(0));
  const cell = (c, r) => { const v = raw[r * Wc + c]; return v > 127 ? v - 256 : v; };
  const inflated = plans[0].grid.data;

  // Floor: the SLAM map as the robot sees it, with the inflation band tinted.
  const k = 8, fc = document.createElement('canvas');
  fc.width = Wc * k; fc.height = Hc * k;
  const g = fc.getContext('2d');
  for (let r = 0; r < Hc; r++) for (let c = 0; c < Wc; c++) {
    const v = cell(c, r), inf = inflated[r * Wc + c];
    let col;
    if (v === 0) col = '#d9dbe0';
    else if (v > 0) col = '#9aa0ab';
    else if (inf === 100) col = '#fbe2d3';
    else { const s = 246 + Math.round((-v - 60) / 67 * 6); col = `rgb(${s},${s},${s + 1})`; }
    g.fillStyle = col;
    g.fillRect(c * k, (Hc - 1 - r) * k, k, k);
  }
  g.strokeStyle = 'rgba(120,125,135,0.18)'; g.lineWidth = 1;
  for (let c = 0; c <= Wc; c += 10) { g.beginPath(); g.moveTo(c * k + 0.5, 0); g.lineTo(c * k + 0.5, Hc * k); g.stroke(); }
  for (let r = 0; r <= Hc; r += 10) { g.beginPath(); g.moveTo(0, r * k + 0.5); g.lineTo(Wc * k, r * k + 0.5); g.stroke(); }
  const tex = new THREE.CanvasTexture(fc);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(Wc * res, Hc * res),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  floor.position.set(ox + Wc * res / 2, oy + Hc * res / 2, 0);
  floor.receiveShadow = true;
  scene.add(floor);
  scene.background = new THREE.Color(0xe9ebef);
  scene.fog = new THREE.Fog(0xe9ebef, 6, 14);

  // Occupied cells, extruded: the map is 2D, so every obstacle is a wall of cells.
  const heights = [0.34, 0.22, 0.26, 0.38, 0.2, 0.16];
  const occupied = [];
  for (let r = 0; r < Hc; r++) for (let c = 0; c < Wc; c++) if (cell(c, r) > 0) {
    const x = ox + (c + 0.5) * res, y = oy + (r + 0.5) * res;
    const idx = map.obstacles.findIndex(([x0, y0, x1, y1]) => x0 < x && x < x1 && y0 < y && y < y1);
    occupied.push([x, y, idx < 0 ? 0.3 : heights[idx]]);
  }
  const box = new THREE.BoxGeometry(res, res, 1);
  box.translate(0, 0, 0.5);
  const walls = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0xc7cbd3, roughness: 0.8 }), occupied.length);
  const m = new THREE.Matrix4();
  occupied.forEach(([x, y, h], i) => walls.setMatrixAt(i, m.makeScale(1, 1, h).setPosition(x, y, 0)));
  walls.castShadow = walls.receiveShadow = true;
  scene.add(walls);

  sun.position.set(-1.5, -3.0, 5.0);
  sun.target.position.set(0, 0, 0);
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 12 });

  // The robot: the course's MBot Omni model, wheels spun from its velocity.
  const gltf = await new GLTFLoader().loadAsync(OMNI);
  const robot = gltf.scene;
  robot.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true;
    if (o.material) { o.material.roughness = 0.55; o.material.metalness = 0.1; } } });
  scene.add(robot);
  const wheels = ['wheel_back', 'wheel_front_right', 'wheel_front_left'].map((name) => {
    const node = robot.getObjectByName(name);
    const radial = new THREE.Vector3(node.position.x, node.position.y, 0).normalize();
    const axle = radial.clone().applyQuaternion(node.quaternion.clone().invert());
    return { node, rest: node.quaternion.clone(), tangent: new THREE.Vector2(-radial.y, radial.x), axle };
  });
  const WHEEL_R = 0.048;
  const spin = [[0, 0, 0]];
  for (let i = 1; i < poses.length; i++) {
    const a = poses[i - 1], b = poses[i], dt = b.t - a.t;
    const cth = Math.cos(-a.theta), sth = Math.sin(-a.theta);
    const bx = a.vx * cth - a.vy * sth, by = a.vx * sth + a.vy * cth;
    spin.push(wheels.map((w, j) => spin[i - 1][j] + (bx * w.tangent.x + by * w.tangent.y) * dt / WHEEL_R));
  }

  const rawLine = fatLine(INK3, 2.2, { dashed: true, dashSize: 0.05, gapSize: 0.04, opacity: 0.9 });
  const sentLine = fatLine(ACCENT, 4.5, { opacity: 0.95 });
  const trail = fatLine(WARM, 3.5, { opacity: 0.95 });
  const dots = [];
  const goalRing = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.014, 12, 48),
    new THREE.MeshStandardMaterial({ color: WARM, emissive: WARM, emissiveIntensity: 0.25 }));
  const goalPin = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.4, 12),
    new THREE.MeshStandardMaterial({ color: WARM }));
  goalPin.rotation.x = Math.PI / 2;
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.09), new THREE.MeshStandardMaterial({ color: WARM, side: THREE.DoubleSide }));
  const goal = new THREE.Group();
  goalPin.position.z = 0.2;
  flag.position.set(0.07, 0, 0.355);
  flag.rotation.x = Math.PI / 2;
  goal.add(goalRing, goalPin, flag);
  scene.add(goal);

  // Legend + minimap.
  const legend = document.createElement('div');
  legend.id = 'legend';
  legend.className = 'card';
  legend.style.cssText = 'right:24px; bottom:64px; position:absolute';
  legend.innerHTML = `<div><i style="border-color:#8a8a91;border-top-style:dashed"></i>A* cells (raw plan)</div>
    <div><i style="border-color:#257de0"></i>sent waypoints (after shortcut)</div>
    <div><i style="border-color:#f47230"></i>where the robot drove</div>
    <div><i style="border:0;height:10px;background:#fbe2d3"></i>15 cm inflation band</div>`;
  $('hud').appendChild(legend);
  const mini = document.createElement('div');
  mini.className = 'card';
  mini.id = 'minimap';
  mini.innerHTML = '<canvas id="mm" width="234" height="180"></canvas>';
  $('hud').appendChild(mini);
  const mm = $('mm').getContext('2d');
  const mmS = 234 / (Wc * res);
  const toMM = (x, y) => [(x - ox) * mmS, 180 - (y - oy) * mmS];

  const t0 = poses[0].t, t1 = poses[poses.length - 1].t;
  const tEnd = Math.min(t1, paths[paths.length - 1].t + 30);
  const pathAt = (t) => lastAt(paths, t);
  const pts = poses.map((p) => new THREE.Vector3(p.x, p.y, 0.012));

  // Smoothed camera focus: the robot's position averaged over +-1.2 s.
  const focus = poses.map((_, i) => {
    let sx = 0, sy = 0, n = 0;
    for (let j = Math.max(0, i - 72); j < Math.min(poses.length, i + 72); j += 4) { sx += poses[j].x; sy += poses[j].y; n++; }
    return [sx / n, sy / n];
  });

  window.duration = tEnd - t0 + 1.5;
  window.renderAt = (time) => {
    const t = t0 + time;
    let i = lastAt(poses, t); if (i < 0) i = 0;
    const p = poses[i];
    robot.position.set(p.x, p.y, 0);
    robot.rotation.set(0, 0, p.theta);
    wheels.forEach((w, j) => w.node.quaternion.copy(w.rest).multiply(new THREE.Quaternion().setFromAxisAngle(w.axle, spin[i][j])));

    const leg = pathAt(t);
    const plan = leg >= 0 ? plans[leg] : null;
    if (plan) {
      const reveal = Math.min(1, (t - paths[leg].t) / 0.8);
      const astar = plan.astar.map(([x, y]) => new THREE.Vector3(x, y, 0.008));
      rawLine.setPoints(astar.slice(0, Math.max(2, Math.ceil(astar.length * reveal))));
      const sent = plan.sent.map(([x, y]) => new THREE.Vector3(x, y, 0.016));
      sentLine.visible = reveal >= 1;
      if (reveal >= 1) sentLine.setPoints(sent);
      dots.forEach((d) => scene.remove(d));
      dots.length = 0;
      if (reveal >= 1) for (const s of sent.slice(1, -1)) {
        if (!s) continue;
        const d = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.01, 24), new THREE.MeshBasicMaterial({ color: ACCENT }));
        d.rotation.x = Math.PI / 2; d.position.copy(s); scene.add(d); dots.push(d);
      }
      goal.visible = true;
      goal.position.set(plan.goal[0], plan.goal[1], 0.015);
    } else { rawLine.visible = sentLine.visible = goal.visible = false; }
    const legStart = leg >= 0 ? lastAt(poses, paths[leg].t) : 0;
    trail.setPoints(pts.slice(Math.max(0, legStart), i + 1));

    const [fx, fy] = focus[i];
    const az = -1.95 + 0.25 * Math.sin(time / 14);
    camera.position.set(fx + 2.6 * Math.cos(az), fy + 2.6 * Math.sin(az), 3.6);
    camera.lookAt(fx + 0.2, fy + 0.15, 0);

    // Minimap.
    mm.drawImage(fc, 0, 0, 234, 180);
    if (plan) {
      mm.strokeStyle = '#257de0'; mm.lineWidth = 2; mm.beginPath();
      plan.sent.forEach(([x, y], j) => { const [u, v] = toMM(x, y); j ? mm.lineTo(u, v) : mm.moveTo(u, v); });
      mm.stroke();
      const [gx, gy] = toMM(...plan.goal);
      mm.fillStyle = '#f47230'; mm.beginPath(); mm.arc(gx, gy, 4, 0, 7); mm.fill();
    }
    mm.strokeStyle = '#f47230'; mm.lineWidth = 1.5; mm.beginPath();
    for (let j = Math.max(0, legStart); j <= i; j += 6) { const [u, v] = toMM(poses[j].x, poses[j].y); j === Math.max(0, legStart) ? mm.moveTo(u, v) : mm.lineTo(u, v); }
    mm.stroke();
    const [rx, ry] = toMM(p.x, p.y);
    mm.fillStyle = '#1d1d1f'; mm.beginPath(); mm.arc(rx, ry, 4.5, 0, 7); mm.fill();

    const speed = Math.hypot(p.vx, p.vy);
    const len = (pl) => pl.slice(1).reduce((s, q, j) => s + Math.hypot(q[0] - pl[j][0], q[1] - pl[j][1]), 0);
    $('live').innerHTML = plan
      ? `<div class="row"><span class="k">goal</span><span><span class="chip">${leg + 1} of ${plans.length}</span> (${fmt(plan.goal[0])}, ${fmt(plan.goal[1])}) m</span></div>` +
        `<div class="row"><span class="k">A* plan</span><span>${plan.astar.length - 1} cells · ${len(plan.astar).toFixed(2)} m · ${plan.astar_ms.toFixed(0)} ms</span></div>` +
        `<div class="row"><span class="k">sent</span><span>${plan.sent.length} waypoints · ${len(plan.sent).toFixed(2)} m</span></div>` +
        `<div class="row"><span class="k">pose</span><span>(${fmt(p.x)}, ${fmt(p.y)}) m · ${speed.toFixed(2)} m/s</span></div>` +
        `<div class="row"><span class="k">to goal</span><span>${Math.hypot(plan.goal[0] - p.x, plan.goal[1] - p.y).toFixed(2)} m</span></div>`
      : `<div class="row"><span class="k">client</span><span class="chip wait">reading SLAM_MAP and SLAM_POSE</span></div>`;
    $('clock').textContent = `t = ${time.toFixed(1)} s · real time`;
    renderer.render(scene, camera);
  };
}

// ---------------------------------------------------------------- go

({ p1: runP1, p3: runP3, p4: runP4 })[RUN]().then(() => {
  window.renderAt(0);
  window.sceneReady = true;
}).catch((e) => { window.sceneError = String(e.stack || e); console.error(e); });
