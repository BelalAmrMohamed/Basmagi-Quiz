// public/src/features/quiz/quiz-bulb.js
// The 3D bulb in the quiz header, measured from assets/images/quiz-icon.svg (512 units).
// Click: bounce, ripple, symbols. Spam: it heats up, shakes, then overloads and reboots.
// Drag: spin it with inertia and sparks. Idle: floats, breathes, fireflies, looks at the cursor.
// Timed and exam modes: it stays still until touched.
// Right click or long press: a menu to hide it (see quiz-bulb-prefs.js).
import { hideBulb, isBulbHidden } from "../../shared/quiz-bulb-prefs.js";

const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js";
// The question mark, copied from quiz-icon.svg
const HOOK = "M 213 189 C 213 158 232 141 257 141 C 281 141 299 156 299 178 C 299 194 290 205 279 213 C 271 219 267 224 267 234 L 267 238 L 242 238 L 242 231 C 242 216 249 208 259 200 C 268 193 272 188 272 180 C 272 171 265 164 256 164 C 245 164 239 172 239 189 Z";
const CX = 256, CY = 240;          // SVG point that sits at the 3D origin
const OVERLOAD = 14;               // fast clicks before it blows
const HALF = 190 * 2.6;            // visible half height: the canvas is 260% of the button

async function mount(host) {
  const T = await import(THREE_URL);
  const root = document.documentElement;
  const R = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  R.setPixelRatio(Math.min(devicePixelRatio, 2));
  R.domElement.style.cssText = "position:absolute;left:-80%;top:-80%;width:260%;height:260%;max-width:none;pointer-events:none";
  host.appendChild(R.domElement);

  const scene = new T.Scene();
  const cam = new T.OrthographicCamera(-HALF, HALF, HALF, -HALF, 1, 3000);
  cam.position.z = 900;
  scene.add(new T.AmbientLight(0xffffff, 1.5));
  const key = new T.DirectionalLight(0xffffff, 2.2); key.position.set(-1, 1.2, 1.4);
  const rim = new T.DirectionalLight(0xe0b0ff, 1.6); rim.position.set(1.4, -0.3, 0.4);
  scene.add(key, rim);

  const rig = new T.Group(), bulb = new T.Group();
  rig.add(bulb); scene.add(rig);
  const V = (x, y) => new T.Vector2(x - CX, CY - y);
  const bez = (...p) => new T.CubicBezierCurve(...p.map(([x, y]) => V(x, y))).getPoints(20);
  const add = (geo, mat, parent = bulb) => { const m = new T.Mesh(geo, mat); parent.add(m); return m; };
  const paint = (color, extra) => new T.MeshPhongMaterial({ color, shininess: 90, specular: 0x666666, ...extra });

  // glass: the right half of the silhouette, turned on the vertical axis
  const profile = [new T.Vector2(0.01, CY - 350),
    ...bez([296, 350], [301, 350], [305, 348], [306, 343]), ...bez([306, 343], [308, 328], [313, 314], [325, 298]),
    ...bez([325, 298], [344, 273], [365, 244], [365, 205]), ...bez([365, 205], [365, 146], [320, 101], [256, 101])];
  profile[profile.length - 1].x = 0.01;
  const glassMat = paint(0x7c22b8, { emissive: 0x2a0752, specular: 0xd9b3ff, shininess: 70 });
  add(new T.LatheGeometry(profile, 72), glassMat);

  // screw base, thread lines and contact tip
  const lathe = (pts) => new T.LatheGeometry(pts.map(([r, y]) => new T.Vector2(r, CY - y)), 48);
  add(lathe([[0.01, 407], [28, 406], [43, 399], [47, 386], [47, 346], [0.01, 346]]), paint(0x9aa0b0, { specular: 0xffffff }));
  add(lathe([[0.01, 419], [15, 417], [27, 411], [31, 402], [0.01, 402]]), paint(0x2c1642));
  for (const y of [357, 372, 387]) {
    const ring = add(new T.TorusGeometry(47, 3, 8, 48), paint(0x5e6475));
    ring.position.y = CY - y; ring.rotation.x = Math.PI / 2; ring.rotation.y = 0.03;
  }

  // small shine spots from the icon
  const shine = new T.MeshBasicMaterial({ color: 0xf0d9ff, transparent: true, opacity: 0.6 });
  for (const [x, y, rx, ry, z, a] of [[198, 138, 18, 11, 80, 38], [174, 162, 11, 7.5, 68, 48]]) {
    const dot = add(new T.SphereGeometry(1, 20, 14), shine, rig);
    dot.position.set(x - CX, CY - y, z + 25); dot.scale.set(rx, ry, 3); dot.rotation.z = (a * Math.PI) / 180;
  }

  // question mark, front and back
  const hook = new T.Shape();
  for (const cmd of HOOK.match(/[MCLZ][^MCLZ]*/g)) {
    const n = (cmd.match(/[\d.]+/g) || []).map(Number), p = [];
    for (let i = 0; i < n.length; i += 2) p.push(V(n[i], n[i + 1]));
    if (cmd[0] === "M") hook.moveTo(p[0].x, p[0].y);
    else if (cmd[0] === "L") hook.lineTo(p[0].x, p[0].y);
    else if (cmd[0] === "C") hook.bezierCurveTo(p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y);
  }
  const square = new T.Shape([V(241, 250), V(268, 250), V(268, 277), V(241, 277)]);
  const ink = paint(0x130524, { emissive: 0x000000 });
  const marks = [0, Math.PI].map((turn) => {
    const g = new T.Group(); g.rotation.y = turn; bulb.add(g);
    for (const shape of [hook, square]) {
      add(new T.ExtrudeGeometry(shape, { depth: 14, bevelThickness: 3, bevelSize: 1.5, bevelOffset: -1.5, curveSegments: 20 }), ink, g).position.z = 96;
    }
    return g;
  });

  // nine rays: [cx, cy, width, height, angle]
  const rayMat = new T.MeshBasicMaterial({ color: 0x9b4fd6 });
  const rays = [[256, 72.5, 10, 27, 0], [181, 88.5, 10, 27, -29], [331, 88.5, 10, 27, 29], [125, 124, 44, 20, 42], [97, 201, 44, 20, 0],
    [125, 278, 44, 20, -42], [387, 124, 44, 20, -42], [415, 201, 44, 20, 0], [387, 278, 44, 20, 42]].map(([x, y, w, h, a]) => {
    const r = 5, q = new T.Shape(), l = -w / 2, b = -h / 2;
    q.moveTo(l + r, b); q.lineTo(-l - r, b); q.quadraticCurveTo(-l, b, -l, b + r); q.lineTo(-l, -b - r); q.quadraticCurveTo(-l, -b, -l - r, -b);
    q.lineTo(l + r, -b); q.quadraticCurveTo(l, -b, l, -b - r); q.lineTo(l, b + r); q.quadraticCurveTo(l, b, l + r, b);
    const m = add(new T.ShapeGeometry(q), rayMat, rig);
    m.rotation.z = (-a * Math.PI) / 180;
    m.userData = { home: V(x, y), dir: V(x, y).sub(V(256, 205)).normalize() };
    return m;
  });

  const canvas = (size, draw) => {
    const c = document.createElement("canvas"); c.width = c.height = size; draw(c.getContext("2d"));
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t;
  };
  const soft = canvas(128, (g) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.35, "rgba(255,255,255,.45)"); grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  });
  const glow = (color, size, z) => {
    const s = new T.Sprite(new T.SpriteMaterial({ map: soft, color, transparent: true, depthWrite: false }));
    s.scale.setScalar(size); s.position.z = z; rig.add(s); return s;
  };
  const halo = glow(0xa243d6, 420, -260);
  halo.position.y = 30;
  const flies = Array.from({ length: 6 }, (_, i) => glow(i % 2 ? 0x5dcaa5 : 0xc98bff, 30, 0));

  const symbols = [["?", "#a243d6"], ["✓", "#10b981"], ["★", "#f59e0b"], ["!", "#ef4444"], ["A", "#3b82f6"], ["B", "#ec4899"]].map(([ch, color]) =>
    canvas(96, (g) => {
      g.font = "900 76px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.lineWidth = 9; g.strokeStyle = "#fff"; g.strokeText(ch, 48, 52); g.fillStyle = color; g.fillText(ch, 48, 52);
    }));

  const parts = [], waves = [];
  const drop = (list, i) => { const [p] = list.splice(i, 1); p.parent?.remove(p); p.material.dispose(); if (p.isMesh) p.geometry.dispose(); };
  const particle = ({ map, color = 0xffffff, size, x = 0, y = 35, vx, vy, life, gravity = 260 }) => {
    if (parts.length >= 160) drop(parts, 0);
    const p = new T.Sprite(new T.SpriteMaterial({ map, color, transparent: true, depthTest: false }));
    p.position.set(x, y, 200); p.scale.setScalar(size);
    p.userData = { vx, vy, life, gravity, spin: (Math.random() - 0.5) * 6 };
    scene.add(p); parts.push(p);
  };
  const burst = (count, speed, map) => {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.45 + Math.random() * 0.8);
      particle({ map: map || symbols[(Math.random() * symbols.length) | 0], size: 38 + Math.random() * 30, vx: Math.cos(a) * v, vy: Math.sin(a) * v + 90, life: 0.7 + Math.random() * 0.7 });
    }
  };
  const wave = (color, delay = 0) => {
    const w = new T.Mesh(new T.RingGeometry(0.94, 1, 64), new T.MeshBasicMaterial({ color, transparent: true, depthTest: false }));
    w.position.set(0, 30, 150); w.userData = { age: -delay }; w.visible = false; scene.add(w); waves.push(w);
  };

  let heat = 0, combo = 0, lastHit = 0, hit = 0, blown = 0;
  let rx = 0, ry = 0, vx = 0, vy = 0, drag = null, moved = 0;
  let lookX = 0, lookY = 0, t = 0, nextWink = 6, nextIdle = 2, sparkDebt = 0, flick = 0;

  const badge = document.createElement("span");
  badge.className = "quiz-bulb-combo"; badge.hidden = true; host.appendChild(badge);

  function poke() {
    if (blown > 0) return; // still rebooting
    const now = performance.now();
    combo = now - lastHit < 650 ? combo + 1 : 1;
    lastHit = now;
    hit = 1;
    heat = Math.min(1, heat + 0.085);
    badge.hidden = combo < 3;
    badge.textContent = `×${combo}`;
    badge.style.animation = "none"; void badge.offsetWidth; badge.style.animation = "";
    navigator.vibrate?.(combo > 8 ? 25 : 10);
    if (combo >= OVERLOAD) return overload();
    burst(4 + Math.min(combo, 8), 240 + combo * 16);
    wave(combo > 7 ? 0xf59e0b : 0xa243d6);
    vy += (Math.random() - 0.5) * (1 + combo * 0.5);
  }

  function overload() {
    blown = 2.6; combo = 0; heat = 1;
    badge.textContent = "💥";
    burst(60, 620);
    burst(30, 420, soft);
    [0xffffff, 0xf59e0b, 0xa243d6].forEach((c, i) => wave(c, i * 0.14));
    vy = 22; vx = 6;
    host.classList.add("is-overload");
    setTimeout(() => host.classList.remove("is-overload"), 600);
  }

  host.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; // right click opens the menu
    drag = { x: e.clientX, y: e.clientY }; moved = 0; vx = vy = 0;
    host.setPointerCapture(e.pointerId);
  });
  host.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    moved += Math.abs(dx) + Math.abs(dy);
    ry += dx * 0.025; rx = T.MathUtils.clamp(rx + dy * 0.02, -1.2, 1.2);
    vy = dx * 0.9; vx = dy * 0.5;
  });
  const release = (e) => { if (!drag) return; drag = null; if (moved < 6 && e.type === "pointerup" && !host.dataset.held) poke(); };
  host.addEventListener("pointerup", release);
  host.addEventListener("pointercancel", release);
  host.addEventListener("keydown", (e) => {
    if (!["Enter", " ", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); // the quiz uses these keys too
    if (e.key === "ArrowLeft") vy -= 7;
    else if (e.key === "ArrowRight") vy += 7;
    else poke();
  });
  const look = (e) => {
    const r = host.getBoundingClientRect();
    lookX = T.MathUtils.clamp((e.clientX - r.left - r.width / 2) / 500, -1, 1);
    lookY = T.MathUtils.clamp((e.clientY - r.top - r.height / 2) / 500, -1, 1);
  };
  addEventListener("pointermove", look, { passive: true });

  const hot = new T.Color(0xff5a1f), cool = new T.Color(0x7c22b8);
  let last = performance.now(), raf = 0, seen = true;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
    const light = root.dataset.theme === "light";
    const mode = root.dataset.quizMode;
    const calm = Boolean(mode) && mode !== "practice"; // no self-started motion during an exam

    hit = Math.max(0, hit - dt * 3);
    heat = Math.max(0, heat - dt * (now - lastHit > 650 ? 0.45 : 0.05));
    if (now - lastHit > 900 && blown <= 0) badge.hidden = true;
    if (blown > 0) { blown -= dt; if (blown <= 0) { badge.hidden = true; heat = 0; wave(0x5dcaa5); burst(14, 260, soft); } }
    // after the bang: dark, then a flickering restart
    const dead = blown > 1.2 ? 1 : blown > 0 ? (Math.sin(blown * 38) > 0 ? 0.8 : 0.1) : 0;

    if (!drag) {
      ry += vy * dt; rx = T.MathUtils.clamp(rx + vx * dt, -1.2, 1.2);
      vy *= Math.exp(-dt * 1.4); vx *= Math.exp(-dt * 2.5);
      if (Math.abs(vy) < 2) { // settle back to face the reader, looking at the cursor
        const front = Math.round(ry / (Math.PI * 2)) * Math.PI * 2;
        ry += (front + (calm ? 0 : lookX * 0.45 + Math.sin(t * 0.8) * 0.18) - ry) * (1 - Math.exp(-dt * 3));
        rx += ((calm ? 0 : lookY * 0.25) - rx) * (1 - Math.exp(-dt * 3));
      }
      if (!calm && (nextWink -= dt) <= 0) { vy += 9; nextWink = 8 + Math.random() * 6; }
    }
    bulb.rotation.set(rx, ry, 0);
    const facing = Math.cos(ry);
    marks[0].visible = facing > -0.15; marks[1].visible = facing < 0.15;

    // a fast spin throws sparks off the rim
    sparkDebt += Math.max(0, Math.abs(vy) - 4) * dt * 4;
    for (; sparkDebt >= 1; sparkDebt--) {
      const a = Math.random() * Math.PI * 2;
      particle({ map: soft, color: Math.random() < 0.5 ? 0xf59e0b : 0xc98bff, size: 24, x: Math.cos(a) * 120, y: 35 + Math.sin(a) * 120, vx: -Math.sin(a) * 260, vy: Math.cos(a) * 260, life: 0.5, gravity: 80 });
    }
    // idle: a bubble now and then, and the odd flicker
    if (!calm && (nextIdle -= dt) <= 0 && blown <= 0) {
      particle({ map: symbols[0], size: 34, x: (Math.random() - 0.5) * 120, y: 150, vx: (Math.random() - 0.5) * 30, vy: 70, life: 1.6, gravity: -10 });
      if (Math.random() < 0.3) flick = 0.35;
      nextIdle = 2.5 + Math.random() * 3;
    }
    flick = Math.max(0, flick - dt);
    const flicker = flick && Math.sin(flick * 60) > 0 ? -0.5 : 0;

    const breathe = calm ? 0.3 : 0.5 + Math.sin(t * 2) * 0.5;
    glassMat.color.copy(cool).lerp(hot, heat * 0.85);
    glassMat.emissive.copy(glassMat.color).multiplyScalar(Math.max(0, 0.25 + breathe * 0.12 + hit * 0.45 + heat * 0.3 + flicker));
    if (dead) { glassMat.color.multiplyScalar(1 - dead * 0.65); glassMat.emissive.multiplyScalar(1 - dead); }
    halo.material.color.copy(glassMat.color).lerp(new T.Color(0xffffff), 0.15);
    halo.material.opacity = Math.max(0, (light ? 0.3 : 0.45) + breathe * 0.15 + hit * 0.4 + heat * 0.3 + flicker * 0.5) * (1 - dead);
    halo.scale.setScalar(400 + breathe * 30 + hit * 120 + heat * 130);
    rayMat.color.set(light ? 0x611e96 : 0xb46cf0).lerp(hot, heat);

    const shake = heat > 0.5 ? (heat - 0.5) * 14 : 0;
    rig.position.set((Math.random() - 0.5) * shake, (calm ? 0 : Math.sin(t * 1.6) * 7) + (Math.random() - 0.5) * shake, 0);
    const squash = Math.sin(hit * Math.PI) * 0.12;
    rig.scale.set(1 + squash, 1 - squash * 0.7, 1 + squash);
    rig.rotation.z = -Math.max(-0.25, Math.min(0.25, vy * 0.02));

    rays.forEach((m, i) => {
      const { home, dir } = m.userData;
      const fly = blown > 1.2 ? Math.sin(((2.6 - blown) / 1.4) * Math.PI) * 190 : 0;
      const d = (calm ? 0 : Math.sin(t * 3 - i * 0.7) * 6) + hit * 28 + heat * 14 + fly;
      m.position.set(home.x + dir.x * d, home.y + dir.y * d, -10);
      m.scale.setScalar(dead ? 1 - dead * 0.5 : 1 + (calm ? 0 : Math.max(0, Math.sin(t * 2.2 - i * 0.7)) * 0.12) + hit * 0.2);
    });
    flies.forEach((f, i) => {
      const a = t * (0.7 + heat * 3) + (i * Math.PI) / 3, r = 200 + Math.sin(t * 1.3 + i) * 22;
      f.position.set(Math.cos(a) * r, 30 + Math.sin(a) * r * 0.38 + Math.sin(a * 2 + i) * 18, Math.sin(a) * 150);
      f.material.opacity = (0.55 + Math.sin(t * 5 + i * 2) * 0.35) * (1 - dead);
      f.visible = !calm || heat > 0.05;
    });

    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i], u = p.userData;
      u.life -= dt; u.vy -= u.gravity * dt;
      p.position.x += u.vx * dt; p.position.y += u.vy * dt;
      p.material.rotation += u.spin * dt; p.material.opacity = Math.max(0, Math.min(1, u.life * 2));
      if (u.life <= 0) drop(parts, i);
    }
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i], age = (w.userData.age += dt);
      w.visible = age >= 0;
      w.scale.setScalar(90 + Math.max(0, age) * 620);
      w.material.opacity = Math.max(0, 0.8 - age * 1.6);
      if (age > 0.5) drop(waves, i);
    }
    R.render(scene, cam);
  }

  // draw only while on screen
  const sync = () => {
    const run = seen && !document.hidden;
    if (run && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    else if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
  };
  new IntersectionObserver((e) => { seen = e[0].isIntersecting; sync(); }).observe(host);
  new ResizeObserver(() => { R.setSize(host.clientWidth * 2.6 || 1, host.clientHeight * 2.6 || 1, false); sync(); }).observe(host);
  document.addEventListener("visibilitychange", sync);
  sync();
}

const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const CHOICES = [
  ["quiz", "إخفاء في هذا الامتحان", "تظل مخفية كلما فتحته",
    svg('<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 22 12a14 14 0 0 1-2.2 3M6.5 6.6A14 14 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/>')],
  ["batch", "إخفاء لمدة 4 امتحانات", "هذا الامتحان و3 بعده",
    svg('<circle cx="12" cy="12" r="9"/><path d="M13.5 16V8l-4.500 5.500h6.500"/>')],
  ["forever", "إخفاء دائمًا", "يمكنك إرجاعها من الإعدادات",
    svg('<path d="M12 3v9M6.3 6.8a8 8 0 1 0 11.4 0"/>')],
];

// the same sources quiz.js reads the quiz id from
const quizId = () => new URLSearchParams(location.search).get("id")
  ?? document.querySelector('meta[name="quiz:id"]')?.content
  ?? location.pathname + location.search;

function attachMenu(host, id) {
  let menu = null, timer = 0, start = null;

  const close = (refocus) => {
    if (!menu) return;
    menu.remove(); menu = null;
    removeEventListener("pointerdown", outside, true);
    removeEventListener("scroll", close, true);
    removeEventListener("resize", close);
    if (refocus === true) host.focus();
  };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };

  const open = (x, y) => {
    close();
    menu = document.createElement("div");
    menu.className = "quiz-bulb-menu";
    menu.setAttribute("role", "menu");
    menu.dir = "rtl";
    menu.tabIndex = -1;
    menu.setAttribute("aria-label", "خيارات اللمبة");
    menu.innerHTML = '<div class="quiz-bulb-menu-head" role="presentation"><img src="/assets/images/quiz-icon.svg" alt=""><span>لمبة الامتحان</span></div>';
    for (const [mode, label, hint, icon] of CHOICES) {
      const item = document.createElement("button");
      item.type = "button"; item.setAttribute("role", "menuitem");
      item.dataset.mode = mode;
      item.innerHTML = `${icon}<span><b>${label}</b><small>${hint}</small></span>`;
      item.addEventListener("click", () => {
        hideBulb(mode, id);
        close();
        host.hidden = true; // off screen, so the 3D loop stops by itself
      });
      menu.appendChild(item);
    }
    menu.addEventListener("keydown", (e) => {
      if (e.key === "Tab") return close();
      e.stopPropagation(); // keep the quiz shortcuts out of the menu
      if (e.key === "Escape") return close(true);
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const items = [...menu.querySelectorAll("button")];
      const at = items.indexOf(document.activeElement);
      items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length].focus();
    });
    document.body.appendChild(menu);
    const { offsetWidth: width, offsetHeight: height } = menu;
    menu.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
    menu.style.transformOrigin = `${x - menu.offsetLeft}px ${y - menu.offsetTop}px`;
    menu.focus({ preventScroll: true });
    addEventListener("pointerdown", outside, true);
    addEventListener("scroll", close, true);
    addEventListener("resize", close);
  };

  const cancel = () => clearTimeout(timer);
  host.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    cancel();
    host.dataset.held = "1";
    if (menu) return; // Android fires this after our own long press
    const r = host.getBoundingClientRect();
    open(e.clientX || r.left, e.clientY || r.bottom);
  });
  // iOS has no contextmenu event: time the press ourselves
  host.addEventListener("pointerdown", (e) => {
    delete host.dataset.held;
    if (e.pointerType === "mouse") return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      host.dataset.held = "1";
      navigator.vibrate?.(30);
      open(start.x, start.y + 24); // below the finger
    }, 550);
  });
  host.addEventListener("pointermove", (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancel();
  });
  host.addEventListener("pointerup", cancel);
  host.addEventListener("pointercancel", cancel);
}

// Keep the bulb opposite the quiz title (RTL -> left, LTR -> right),
// and centered below when the title fills the whole row (e.g. phones or long titles).
function attachPlacement(host) {
  const headerTop = host.closest(".header-top");
  const title = document.getElementById("quizTitle");
  if (!headerTop || !title) return;

  const infoBtn = document.getElementById("quizInfoBtn");
  const measureTitleWidth = () => {
    const range = document.createRange();
    range.selectNodeContents(title);
    let totalWidth = 0;
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0) totalWidth += rect.width;
    }
    const infoWidth = infoBtn && infoBtn.offsetParent ? infoBtn.offsetWidth + 10 : 0;
    return totalWidth + infoWidth;
  };

  const sync = () => {
    const dir = title.getAttribute("dir") || getComputedStyle(title).direction || "rtl";
    const resolvedDir = dir === "ltr" ? "ltr" : "rtl";
    if (headerTop.dir !== resolvedDir) headerTop.dir = resolvedDir;

    if (host.hidden) {
      headerTop.classList.remove("is-bulb-centered");
      return;
    }

    const rowWidth = headerTop.clientWidth;
    if (!rowWidth) return;
    const isNarrow = window.matchMedia("(max-width: 768px)").matches;
    const bulbWidth = host.offsetWidth || (window.matchMedia("(max-width: 600px)").matches ? 68 : 96);
    const gap = 24;
    const titleWidth = measureTitleWidth();
    // If the title needs almost the entire row width beside the bulb, center the bulb underneath.
    const fullRow = isNarrow || titleWidth > rowWidth - bulbWidth - gap;
    headerTop.classList.toggle("is-bulb-centered", fullRow);
  };

  sync();
  new MutationObserver(sync).observe(title, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["dir"],
  });
  new ResizeObserver(sync).observe(headerTop);
  document.fonts?.ready.then(sync);
}

const host = document.getElementById("quizBulb");
if (host) {
  const id = quizId();
  if (isBulbHidden(id)) host.hidden = true; // nothing to download or draw
  else {
    attachPlacement(host);
    attachMenu(host, id);
    const start = () => mount(host)
      .then(() => host.querySelector("img")?.remove())
      .catch((error) => console.warn("Quiz bulb unavailable, keeping the icon:", error));
    const idle = () => (window.requestIdleCallback ? requestIdleCallback(start, { timeout: 3000 }) : setTimeout(start, 300));
    if (document.readyState === "complete") idle();
    else window.addEventListener("load", idle, { once: true });
  }
}
