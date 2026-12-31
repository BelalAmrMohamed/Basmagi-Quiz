// public/src/features/home/brain3d.js
// 3D header brain (الباشـمبصمج), built from the shapes in ai-agent.svg.
// const brain = await mountBrain(el); brain.spark(); brain.set({ speed, light, follow, activity })
// activity: null (idle) | "thinking" | "tool" | "retrying" | "done" | "error" — see brain-moves.js
// since: performance.now() when the current wait began (long waits calm down)
import { blendPose, brainPose, calmAmount, calmRate, isOneShot } from "./brain-moves.js";

const SRC = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js";

const SCALE = 0.45; // SVG units -> scene units: same visual size as the header bulb
const DOME = 85; // half thickness of the brain, in SVG units
const CENTER = [256, 205];

// Cubic segments, exactly as in ai-agent.svg: [start, control, control, end]
const LEFT_OUTLINE = [
  [[256, 385], [185, 385], [155, 375], [145, 335]],
  [[145, 335], [90, 322], [68, 255], [108, 200]],
  [[108, 200], [68, 145], [90, 78], [145, 65]],
  [[145, 65], [155, 15], [210, -5], [256, 30]],
];
const LEFT_FOLDS = [
  [[145, 65], [145, 85], [152, 103], [164, 118]],
  [[145, 335], [145, 315], [152, 297], [164, 282]],
  [[256, 254], [218, 254], [196, 232], [196, 205]],
];
const mirror = (seg) => seg.map(([x, y]) => [512 - x, y]);
const RIGHT_FOLDS = [
  mirror(LEFT_FOLDS[0]),
  mirror(LEFT_FOLDS[1]),
  [[256, 146], [294, 146], [316, 168], [316, 195]],
];
const MIDLINE = [[256, 30], [256, 148], [256, 266], [256, 385]];
const RAYS = [
  [15, 65, 45, 85], [15, 200, 45, 200], [15, 335, 45, 315],
  [497, 65, 467, 85], [497, 200, 467, 200], [497, 335, 467, 315],
];

async function mount(host, opts = {}) {
  const T = await import(SRC);
  // float: touch screens have no cursor to follow, so the model turns by itself (CSS adds the levitation)
  const s = { speed: 1, follow: true, light: false, yaw: 0, activity: null, since: null, interactive: false, float: matchMedia("(hover: none)").matches, ...opts };

  const canvasScale = s.interactive ? 2.6 : 1.5;
  const canvasInset = `${-((canvasScale - 1) / 2) * 100}%`;
  const canvasPct = `${canvasScale * 100}%`;
  const camHalf = 198 * (canvasScale / 1.5);
  const R = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  R.setPixelRatio(Math.min(devicePixelRatio, 2));
  R.domElement.style.cssText = `position:absolute;left:${canvasInset};top:${canvasInset};width:${canvasPct};height:${canvasPct};max-width:none;pointer-events:none`;
  const scene = new T.Scene();
  const cam = new T.OrthographicCamera(-camHalf, camHalf, camHalf, -camHalf, 1, 2000);
  cam.position.z = 600;

  const rig = new T.Group(); // bob + wobble
  const brain = new T.Group(); // turns
  brain.scale.setScalar(SCALE);
  rig.add(brain);
  scene.add(rig);

  const W = (x, y, z = 0) => new T.Vector3(x - CENTER[0], 256 - y, z);
  const rgb = (hex) => new T.Vector3(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
  const lift = { value: 0 }; // shared brightness kick on click

  // Flat icon colors with a light view-space shading; left and right halves differ, as in the icon.
  const paint = (left, right = left, depth = 0.1) =>
    new T.ShaderMaterial({
      uniforms: { uL: { value: rgb(left) }, uR: { value: rgb(right) }, uLift: lift, uDepth: { value: depth } },
      vertexShader:
        "varying vec3 vN; varying float vX; void main(){ vN = normalize(normalMatrix * normal); vX = position.x;" +
        " gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader:
        "uniform vec3 uL; uniform vec3 uR; uniform float uLift; uniform float uDepth; varying vec3 vN; varying float vX;" +
        " void main(){ vec3 n = normalize(vN); vec3 c = vX < 0.0 ? uL : uR;" +
        " float d = max(dot(n, normalize(vec3(-.35, .5, .8))), 0.0);" +
        " float g = pow(max(dot(n, normalize(vec3(-.3, .45, 1.0))), 0.0), 60.0);" +
        " gl_FragColor = vec4(c * (1.0 + uDepth * (d - .75)) + g * uDepth * .3 + uLift * .16, 1.0); }",
    });
  const add = (geometry, material, parent = brain) => {
    const mesh = new T.Mesh(geometry, material);
    parent.add(mesh);
    return mesh;
  };

  // ── Puffy body: rings from the center out to the exact outline, front and back ──
  const curve = (seg) => new T.CubicBezierCurve(...seg.map(([x, y]) => new T.Vector2(x, y)));
  const half = LEFT_OUTLINE.flatMap((seg) => curve(seg).getPoints(40).slice(0, -1));
  half.push(new T.Vector2(256, 30));
  const loop = [...half, ...half.slice(1, -1).reverse().map((p) => new T.Vector2(512 - p.x, p.y))];
  const polar = loop
    .map((p) => ({ a: Math.atan2(p.y - CENTER[1], p.x - CENTER[0]), r: Math.hypot(p.x - CENTER[0], p.y - CENTER[1]) }))
    .sort((a, b) => a.a - b.a);
  const rimRadius = (a) => {
    let i = polar.findIndex((p) => p.a >= a);
    if (i < 0) i = 0;
    const hi = polar[i], lo = polar[(i - 1 + polar.length) % polar.length];
    const span = (hi.a - lo.a + Math.PI * 2) % (Math.PI * 2) || 1;
    return lo.r + (hi.r - lo.r) * Math.min(1, ((a - lo.a + Math.PI * 2) % (Math.PI * 2)) / span);
  };
  // flat at the edge so the outline keeps its full width, like the icon; rounded further in
  const profile = (r) => {
    const u = Math.min(1, Math.max(0, (1 - r) / 0.5));
    return DOME * 0.8 * u * u * (3 - 2 * u);
  };
  const heightAt = (x, y) => {
    const dx = x - CENTER[0], dy = y - CENTER[1];
    return profile(Math.min(1, Math.hypot(dx, dy) / rimRadius(Math.atan2(dy, dx))));
  };

  const RINGS = 28;
  const dome = (side) => {
    const pos = [], index = [], n = loop.length;
    for (let k = 0; k <= RINGS; k++) {
      const r = Math.sin((k / RINGS) * (Math.PI / 2)); // denser rings near the steep edge
      for (const p of loop) {
        const v = W(CENTER[0] + (p.x - CENTER[0]) * r, CENTER[1] + (p.y - CENTER[1]) * r, side * profile(r));
        pos.push(v.x, v.y, v.z);
      }
    }
    for (let k = 0; k < RINGS; k++) {
      for (let i = 0; i < n; i++) {
        const a = k * n + i, b = k * n + ((i + 1) % n), c = a + n, d = b + n;
        index.push(a, b, c, b, d, c);
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    // make the normals point away from the body on both sides, whatever the winding
    const nrm = g.attributes.normal;
    if (Math.sign(nrm.getZ(n * Math.floor(RINGS / 2))) !== side) for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
    return g;
  };
  const fill = paint("#FFDF5B", "#FFD000", 0.04); // nearly flat, like the icon
  fill.side = T.DoubleSide;
  add(dome(1), fill);
  add(dome(-1), fill);

  // ── Raised strokes: outline rim, folds and mid line, as rounded tubes ──
  const ink = paint("#FFF49C", "#FFE156", 0.04);
  const knob = new T.SphereGeometry(16, 20, 14);
  const paths = []; // the pulses run along these
  const inkL = paint("#FFF49C"), inkR = paint("#FFE156"); // knobs sit at local x = 0, so tint per side
  const tube = (points, closed = false) => {
    const path = new T.CatmullRomCurve3(points, closed);
    add(new T.TubeGeometry(path, Math.max(48, points.length), 16, 16, closed), ink);
    if (!closed) {
      for (const end of [points[0], points[points.length - 1]]) add(knob, end.x < 0 ? inkL : inkR).position.copy(end);
    }
    return path;
  };
  paths.push(tube(loop.map((p) => W(p.x, p.y)), true));
  const onSurface = (seg, side) =>
    curve(seg).getPoints(32).map((p) => W(p.x, p.y, side * (heightAt(p.x, p.y) + 2)));
  for (const side of [1, -1]) {
    for (const seg of [...LEFT_FOLDS, ...RIGHT_FOLDS, MIDLINE]) {
      const path = tube(onSurface(seg, side));
      if (side > 0) paths.push(path);
    }
  }

  // ── Screw base ──
  const lathe = (points) => new T.LatheGeometry(points.map(([r, y]) => new T.Vector2(r, 256 - y)), 48);
  const corner = (r0, y0, rc, yc, r1, y1) =>
    new T.QuadraticBezierCurve(new T.Vector2(r0, y0), new T.Vector2(rc, yc), new T.Vector2(r1, y1))
      .getPoints(10).map((p) => [p.x, p.y]);
  add(lathe([[0.01, 460], ...corner(37, 460, 75, 460, 75, 422), [75, 385], [0.01, 385]]), paint("#B3ECFF", "#9BE4FF"));
  add(lathe([[0.01, 512], ...corner(10, 512, 55, 512, 55, 467), [55, 445], [0.01, 445]]), paint("#594FA1", "#433A85"));

  // ── Rays ──
  const rays = RAYS.map(([x1, y1, x2, y2]) => {
    const a = W(x1, y1), b = W(x2, y2);
    const mesh = add(new T.CapsuleGeometry(15, a.distanceTo(b), 6, 14), paint(x1 < 256 ? "#FFF49C" : "#FFE156"));
    const home = a.clone().add(b).multiplyScalar(0.5);
    mesh.rotation.z = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2;
    mesh.userData = { home, dir: home.clone().sub(W(CENTER[0], CENTER[1])).normalize() };
    return mesh;
  });

  // ── Sprites: halo, thought pulses, orbiting AI sparkles, shock ring ──
  const texture = (size, draw) => {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    draw(c.getContext("2d"), size / 2);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    return t;
  };
  const radial = (stops) => (g, m) => {
    const r = g.createRadialGradient(m, m, 0, m, m, m);
    stops.forEach(([at, color]) => r.addColorStop(at, color));
    g.fillStyle = r;
    g.fillRect(0, 0, m * 2, m * 2);
  };
  const halo = new T.Sprite(new T.SpriteMaterial({
    map: texture(256, radial([[0.2, "rgba(255,190,20,.9)"], [1, "rgba(255,160,0,0)"]])),
    depthWrite: false,
  }));
  halo.position.set(0, 20, -200);
  rig.add(halo);

  const COLORS = ["#7c4dff", "#06b6d4", "#ec4899", "#6366f1", "#10b981"];
  const star = COLORS.map((color) => texture(96, (g, m) => {
    g.beginPath();
    g.moveTo(m, 4);
    for (const [x, y] of [[92, m], [m, 92], [4, m], [m, 4]]) g.quadraticCurveTo(m, m, x, y);
    g.lineWidth = 7; g.strokeStyle = "#fff"; g.stroke();
    g.fillStyle = color; g.fill();
  }));
  const dot = COLORS.map((color) => texture(64, radial([[0, "#ffffff"], [0.28, "#ffffff"], [0.5, color], [1, "rgba(124,77,255,0)"]])));
  const ringTex = COLORS.map((color) => texture(256, (g, m) => {
    g.beginPath(); g.arc(m, m, m - 8, 0, Math.PI * 2);
    g.lineWidth = 6; g.strokeStyle = color; g.stroke();
  }));

  const parts = [];
  const sprite = (map, parent, data) => {
    if (parts.length >= 180) drop(0);
    const p = new T.Sprite(new T.SpriteMaterial({ map, transparent: true, depthWrite: false, depthTest: data.kind === "pulse" }));
    p.userData = data;
    parent.add(p);
    parts.push(p);
    return p;
  };
  const drop = (i) => {
    const [p] = parts.splice(i, 1);
    p.parent.remove(p);
    p.material.dispose();
  };
  const pulse = (color, delay = 0) => {
    const path = paths[(Math.random() * paths.length) | 0];
    const dir = Math.random() < 0.5 ? 1 : -1;
    const from = Math.random();
    // inner paths are short and run end to end; the rim is a loop, so a pulse runs part of it
    sprite(dot[color], brain, { kind: "pulse", path, dir, from, age: -delay, life: 0.7 + Math.random() * 0.5 });
  };

  // Shock ring and orbiting sparkles.
  const burst = (main, turn) => {
    sprite(ringTex[main], rig, { kind: "ring", age: 0, life: 0.7 }).position.set(0, 12, 130);
    const stars = 7 + ((Math.random() * 6) | 0), offset = Math.random() * Math.PI * 2;
    for (let i = 0; i < stars; i++) {
      sprite(star[i % 3 ? main : (Math.random() * COLORS.length) | 0], scene, {
        kind: "star", turn, age: -Math.random() * 0.15, life: 0.9 + Math.random() * 0.6,
        angle: offset + (i / stars) * Math.PI * 2,
        reach: 80 + Math.random() * 60, size: 24 + Math.random() * 30,
      });
    }
  };

  const OVERLOAD = 12, HOLD_MS = 520;
  let tx = 0, ty = 0, t = 0, last = 0, flash = 0, jelly = 0, spin = 0, spinGoal = 0, turnX = 0, turnY = 0;
  let rx = 0, ry = 0, vx = 0, vy = 0, drag = null, dragStart = null, moved = 0, held = false, holding = false, holdTimer = 0, sparkDebt = 0;
  let charge = 0, combo = 0, lastHit = 0, storm = 0, scan = 0;
  let raf = 0, seen = true, nextThought = 1.5, clock = 0, lastMove = "", activity = null, nextSpin = 8, alive = true;
  let shown = null, from = null, mix = 1; // last routine pose, and the blend away from it
  const clamp = T.MathUtils.clamp;
  const badge = s.interactive ? document.createElement("span") : null;
  if (badge) { badge.className = "header-brain-badge"; badge.hidden = true; host.appendChild(badge); }
  const showBadge = (text) => {
    if (!badge) return;
    badge.hidden = false;
    badge.textContent = text;
    badge.style.animation = "none"; void badge.offsetWidth; badge.style.animation = "";
  };

  function fireSpark(fromPointer = false) {
    const main = (Math.random() * COLORS.length) | 0;
    const turn = Math.random() < 0.5 ? -1 : 1;
    const now = performance.now();
    if (s.interactive) {
      combo = now - lastHit < 700 ? combo + 1 : 1;
      lastHit = now;
      charge = Math.min(1, charge + 0.095);
      if (combo >= 3) showBadge(`×${combo}`);
      navigator.vibrate?.(combo > 7 ? 20 : 10);
      if (combo >= OVERLOAD) {
        triggerStorm();
        if (fromPointer) s.onTap?.();
        return;
      }
      flash = Math.min(1.5, 0.85 + charge * 0.5);
      jelly = Math.min(1.4, 0.85 + charge * 0.45);
      vy += turn * (2 + combo * 0.7);
      burst(main, turn);
      const count = 10 + Math.min(combo * 2, 16);
      for (let i = 0; i < count; i++) pulse(i % 2 ? main : (Math.random() * COLORS.length) | 0, i * 0.03);
    } else {
      flash = jelly = 1;
      spinGoal += turn * Math.PI * 2;
      burst(main, turn);
      for (let i = 0; i < 12; i++) pulse(main, i * 0.04);
    }
    if (fromPointer) s.onTap?.();
    sync();
  }

  function triggerStorm() {
    storm = 2.6; combo = 0; charge = 1; flash = 1.6; jelly = 1.5;
    showBadge("⚡");
    spinGoal += Math.PI * 4;
    vy = 18; vx = 4;
    [0, 1, 2].forEach((c, i) => {
      sprite(ringTex[c], rig, { kind: "ring", age: -i * 0.14, life: 0.85 }).position.set(0, 12, 130);
    });
    burst(0, 1);
    burst(1, -1);
    for (let i = 0; i < 36; i++) pulse(i % COLORS.length, i * 0.025);
    host.classList.add("is-storm");
    setTimeout(() => host.classList.remove("is-storm"), 700);
    navigator.vibrate?.([20, 35, 20, 35, 40]);
    s.onOverload?.();
    sync();
  }

  function triggerLongPress() {
    held = true; holding = false;
    host.classList.remove("is-charging");
    scan = 2.4; flash = 1.05;
    spinGoal += Math.PI * 2;
    sprite(ringTex[1], rig, { kind: "ring", age: 0, life: 0.95 }).position.set(0, 12, 130);
    sprite(ringTex[3], rig, { kind: "ring", age: -0.2, life: 0.95 }).position.set(0, 12, 130);
    for (let i = 0; i < 18; i++) pulse(i % 2 ? 1 : 3, i * 0.045);
    navigator.vibrate?.(35);
    s.onLongPress?.();
    sync();
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    const idle = s.speed > 0;
    t += dt * s.speed;
    flash = Math.max(0, flash - dt * 1.3);
    jelly = Math.max(0, jelly - dt * 1.1);
    charge = Math.max(0, charge - dt * (now - lastHit > 700 ? 0.42 : 0.04));
    storm = Math.max(0, storm - dt);
    scan = Math.max(0, scan - dt);
    if (badge && now - lastHit > 950 && storm <= 0) badge.hidden = true;
    spin += (spinGoal - spin) * (1 - Math.exp(-dt * (storm > 0 ? 5.2 : 4.5)));
    if (Math.abs(spinGoal - spin) < 0.004) spin = spinGoal = 0; // whole turns: 0 looks the same

    const sway = s.float ? Math.sin(t * 0.7 + 2) * 0.55 + tx * 0.3 : s.follow ? tx * 0.45 : Math.sin(t * 0.6) * 0.25;
    const goalY = idle ? sway : 0;
    if (idle && s.float && !s.activity && !drag && (nextSpin -= dt) <= 0) { spinGoal -= Math.PI * 2; nextSpin = 8; }
    const goalX = idle && s.follow ? ty * 0.2 : 0;
    const ease = 1 - Math.exp(-dt * 6);
    if (!drag) {
      ry += vy * dt; rx = clamp(rx + vx * dt, -1.1, 1.1);
      vy *= Math.exp(-dt * 1.5); vx *= Math.exp(-dt * 2.5);
      if (Math.abs(vy) < 1.8) {
        const front = Math.round(ry / (Math.PI * 2)) * Math.PI * 2;
        ry += (front - ry) * ease;
        rx += (0 - rx) * ease;
      }
    }
    turnY += (goalY - turnY) * ease;
    turnX += (goalX - turnX) * ease;
    brain.rotation.set(turnX + rx, turnY + ry + spin + s.yaw, 0);

    // fast spin throws colorful synapse sparks around the brain
    sparkDebt += Math.max(0, Math.abs(vy) - 4.5) * dt * 4;
    for (; sparkDebt >= 1; sparkDebt--) {
      sprite(star[(Math.random() * COLORS.length) | 0], scene, {
        kind: "star", turn: vy >= 0 ? 1 : -1, age: 0, life: 0.55 + Math.random() * 0.25,
        angle: Math.random() * Math.PI * 2, reach: 65 + Math.random() * 45, size: 18 + Math.random() * 16,
      });
    }

    const wobble = Math.sin((1 - jelly) * 24) * jelly * jelly * 0.1 + (storm > 0 ? Math.sin(t * 28) * 0.05 : 0);
    rig.scale.set(1 + wobble + (holding ? -0.05 : 0), 1 - wobble + (holding ? -0.05 : 0), 1);
    rig.position.y = Math.sin(t * (1.4 + (storm > 0 ? 5 : 0)) + 1.6) * (storm > 0 ? 8 : 3) + (scan > 0 ? 6 : 0);

    // Working: the routine for this activity replaces the idle pose.
    if (idle && s.activity) {
      const once = isOneShot(s.activity);
      if (s.activity !== activity) {
        // thinking <-> tool keeps the routine clock and blends from the pose on screen, so nothing jumps
        from = activity ? shown : null;
        mix = 0;
        if (!activity || once) clock = 0;
        activity = s.activity;
        lastMove = "";
      }
      const calm = once || s.since == null ? 0 : calmAmount((now - s.since) / 1000);
      clock += dt * s.speed * calmRate(calm, lastMove);
      mix = Math.min(1, mix + dt / 0.35);
      const pose = (shown = blendPose(from, brainPose(activity, clock), mix));
      brain.rotation.set(pose.rx + rx, pose.ry + ry + spin + s.yaw, pose.rz);
      rig.position.y = pose.y;
      rig.scale.set(1 + pose.squash, 1 - pose.squash, 1);
      if (pose.move !== lastMove) {
        lastMove = pose.move;
        // A burst of sparkles with the big moves, more often while a tool runs.
        if (!calm && (pose.move === "flip" || (activity === "tool" && pose.move === "spin"))) burst((Math.random() * COLORS.length) | 0, 1);
      }
      if (!calm && activity !== "error") nextThought = Math.min(nextThought, 0.45);
    } else {
      activity = null;
    }
    lift.value = flash + (holding ? 0.35 : 0) + (storm > 0 ? 0.45 : 0);

    rays.forEach((m, i) => {
      const { home, dir } = m.userData;
      const d = Math.sin(t * (3 + charge * 6) + i * 1.1) * (4 + charge * 5) + flash * 14 + (storm > 0 ? 18 : 0) + (scan > 0 ? 8 : 0);
      m.position.set(home.x + dir.x * d, home.y + dir.y * d, 0);
    });
    halo.material.opacity = Math.min(0.95, (s.light ? 0.3 : 0.26) + flash * 0.4 + charge * 0.25 + (storm > 0 ? 0.35 : 0) + (scan > 0 ? 0.2 : 0));
    halo.material.blending = s.light ? T.NormalBlending : T.AdditiveBlending;
    halo.scale.setScalar(215 + flash * 60 + charge * 40 + (storm > 0 ? 60 : 0) + Math.sin(t * (2 + charge * 5)) * 5);

    if (idle && (nextThought -= dt) <= 0) {
      pulse((Math.random() * COLORS.length) | 0);
      nextThought = storm > 0 ? 0.08 : holding ? 0.22 : (1.2 + Math.random() * 1.6) * (1 - charge * 0.65);
    }

    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i], u = p.userData;
      u.age += dt;
      const k = u.age / u.life;
      if (k >= 1) { drop(i); continue; }
      p.visible = k >= 0;
      if (!p.visible) continue;
      p.material.opacity = Math.min(1, (1 - k) * 2.2);
      if (u.kind === "pulse") {
        const closed = u.path.closed;
        let at = closed ? u.from + u.dir * k * 0.35 : u.dir > 0 ? k : 1 - k;
        at = ((at % 1) + 1) % 1;
        u.path.getPointAt(at, p.position);
        p.position.z += p.position.z >= 0 ? 18 : -18;
        p.scale.setScalar(62);
      } else if (u.kind === "star") {
        const angle = u.angle + u.turn * k * 3;
        const radius = 45 + u.reach * (1 - (1 - k) * (1 - k));
        p.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius + 12, 140);
        p.material.rotation = angle * 2;
        p.scale.setScalar(u.size * Math.min(1, k * 6) * (1 - k * 0.4));
      } else {
        p.scale.setScalar(70 + k * 300);
        p.material.opacity = (1 - k) * 0.8;
      }
    }

    R.render(scene, cam);

    // Nothing moving (High Performance Mode, at rest): stop drawing until something wakes us.
    if (!idle && !drag && !parts.length && !flash && !jelly && !spin && !storm && !scan && Math.abs(turnY) + Math.abs(turnX) + Math.abs(ry) + Math.abs(rx) + Math.abs(vy) + Math.abs(vx) < 0.005) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  const sync = () => {
    const run = alive && seen && !document.hidden;
    if (run && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    else if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
  };
  const move = (e) => {
    if (!s.speed) return;
    const r = host.getBoundingClientRect();
    tx = clamp((e.clientX - r.left - r.width / 2) / 500, -1, 1);
    ty = clamp((e.clientY - r.top - r.height / 2) / 500, -1, 1);
  };
  const tilt = (e) => {
    if (e.gamma == null || !s.speed) return;
    tx = clamp(e.gamma / 30, -1, 1);
    ty = clamp((e.beta - 45) / 40, -1, 1);
  };
  const cancelHold = () => { clearTimeout(holdTimer); holdTimer = 0; holding = false; host.classList.remove("is-charging"); };
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY };
    dragStart = { x: e.clientX, y: e.clientY };
    moved = 0; held = false; vx = vy = 0;
    host.setPointerCapture?.(e.pointerId);
    cancelHold();
    holding = true;
    host.classList.add("is-charging");
    holdTimer = setTimeout(triggerLongPress, HOLD_MS);
    sync();
  };
  const onPointerMove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    moved += Math.abs(dx) + Math.abs(dy);
    if (dragStart && Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 8) cancelHold();
    ry += dx * 0.028; rx = clamp(rx + dy * 0.02, -1.1, 1.1);
    vy = dx * 0.9; vx = dy * 0.45;
    sync();
  };
  const onPointerUp = (e) => {
    if (!drag) return;
    const wasHeld = held;
    cancelHold();
    drag = null; dragStart = null;
    if (e.type === "pointerup" && moved < 6 && !wasHeld) fireSpark(true);
  };
  const onContext = (e) => { if (s.interactive) e.preventDefault(); };

  host.appendChild(R.domElement);
  addEventListener("pointermove", move, { passive: true });
  addEventListener("deviceorientation", tilt);
  if (s.interactive) {
    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("pointermove", onPointerMove);
    host.addEventListener("pointerup", onPointerUp);
    host.addEventListener("pointercancel", onPointerUp);
    host.addEventListener("contextmenu", onContext);
  }
  document.addEventListener("visibilitychange", sync);
  const io = new IntersectionObserver((e) => { seen = e[0].isIntersecting; sync(); });
  io.observe(host);
  const ro = new ResizeObserver(() => {
    const w = host.clientWidth * canvasScale || 1, h = host.clientHeight * canvasScale || 1;
    R.setSize(w, h, false);
    cam.top = camHalf;
    cam.bottom = -camHalf;
    cam.left = -camHalf * w / h;
    cam.right = camHalf * w / h;
    cam.updateProjectionMatrix();
    sync();
  });
  ro.observe(host);
  sync();

  return {
    set(o) { Object.assign(s, o); sync(); },
    /** Forgets the previous wait: no leftover sparkles, spin or pose. */
    reset() {
      while (parts.length) drop(parts.length - 1);
      flash = jelly = spin = spinGoal = 0;
      activity = shown = from = null;
    },
    /** Click effect: spin + jelly wobble, thought pulses on the folds, orbiting sparkles. Stacks on repeat clicks. */
    spark() {
      fireSpark(false);
    },
    destroy() {
      cancelHold();
      alive = false;
      sync();
      io.disconnect();
      ro.disconnect();
      removeEventListener("pointermove", move);
      removeEventListener("deviceorientation", tilt);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointercancel", onPointerUp);
      host.removeEventListener("contextmenu", onContext);
      host.classList.remove("is-charging", "is-storm");
      badge?.remove();
      document.removeEventListener("visibilitychange", sync);
      R.dispose();
      R.domElement.remove();
    },
  };
}

export { mount as mountBrain };
