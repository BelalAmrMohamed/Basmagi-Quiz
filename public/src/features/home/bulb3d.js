// public/src/features/home/bulb3d.js
// 3D header bulb, built from the shapes in favicon.svg. await mountBulb(el, {onTap})
  const SRC = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
  const ART = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 256 256\" width=\"256\" height=\"256\"> <defs> <linearGradient id=\"bulbGrad\" x1=\"25%\" y1=\"15%\" x2=\"75%\" y2=\"85%\"> <stop offset=\"0%\" stop-color=\"#FFE600\" /> <stop offset=\"55%\" stop-color=\"#FFC700\" /> <stop offset=\"100%\" stop-color=\"#F29400\" /> </linearGradient> <linearGradient id=\"bulbShade\" x1=\"30%\" y1=\"30%\" x2=\"80%\" y2=\"90%\"> <stop offset=\"0%\" stop-color=\"#FF9D00\" stop-opacity=\"0\" /> <stop offset=\"65%\" stop-color=\"#F08A00\" stop-opacity=\"0.45\" /> <stop offset=\"100%\" stop-color=\"#E07600\" stop-opacity=\"0.9\" /> </linearGradient> <linearGradient id=\"leftEdge\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"0%\"> <stop offset=\"0%\" stop-color=\"#E58500\" stop-opacity=\"0.85\" /> <stop offset=\"100%\" stop-color=\"#FFD400\" stop-opacity=\"0\" /> </linearGradient> <linearGradient id=\"metalGrad\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"0%\"> <stop offset=\"0%\" stop-color=\"#767676\" /> <stop offset=\"18%\" stop-color=\"#D8D8D8\" /> <stop offset=\"32%\" stop-color=\"#FFFFFF\" /> <stop offset=\"48%\" stop-color=\"#8C8C8C\" /> <stop offset=\"68%\" stop-color=\"#E6E6E6\" /> <stop offset=\"86%\" stop-color=\"#B0B0B0\" /> <stop offset=\"100%\" stop-color=\"#6A6A6A\" /> </linearGradient> <linearGradient id=\"metalCapGrad\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"0%\"> <stop offset=\"0%\" stop-color=\"#4A423A\" /> <stop offset=\"25%\" stop-color=\"#C8C4BE\" /> <stop offset=\"40%\" stop-color=\"#FFFFFF\" /> <stop offset=\"62%\" stop-color=\"#7D766E\" /> <stop offset=\"85%\" stop-color=\"#B8B2AA\" /> <stop offset=\"100%\" stop-color=\"#4A423A\" /> </linearGradient> <radialGradient id=\"tipGrad\" cx=\"45%\" cy=\"30%\" r=\"60%\"> <stop offset=\"0%\" stop-color=\"#754916\" /> <stop offset=\"55%\" stop-color=\"#331E06\" /> <stop offset=\"100%\" stop-color=\"#0D0701\" /> </radialGradient> <clipPath id=\"bulbClip\"> <path d=\"M 128 38 C 88 38, 60 66, 60 103 C 60 130, 76 146, 87 161 C 93 170, 96 180, 97 190 C 97.5 193, 100 194, 104 194 L 152 194 C 156 194, 158.5 193, 159 190 C 160 180, 163 170, 169 161 C 180 146, 196 130, 196 103 C 196 66, 168 38, 128 38 Z\" /> </clipPath> </defs><path d=\"M 128 38 C 88 38, 60 66, 60 103 C 60 130, 76 146, 87 161 C 93 170, 96 180, 97 190 C 97.5 193, 100 194, 104 194 L 152 194 C 156 194, 158.5 193, 159 190 C 160 180, 163 170, 169 161 C 180 146, 196 130, 196 103 C 196 66, 168 38, 128 38 Z\" fill=\"none\" stroke=\"#f29a00\" stroke-width=\"5\"/><rect x=\"96\" y=\"194\" width=\"64\" height=\"40\" fill=\"url(#metalGrad)\"/> <g clip-path=\"url(#bulbClip)\"> <rect x=\"55\" y=\"35\" width=\"146\" height=\"165\" fill=\"url(#bulbGrad)\" /> <ellipse cx=\"122\" cy=\"95\" rx=\"52\" ry=\"50\" fill=\"#FFE600\" opacity=\"0.7\" /> <path d=\"M 150 38 C 185 45, 200 75, 198 108 C 195 140, 172 158, 162 195 L 94 195 C 94 175, 86 155, 70 135 C 92 145, 128 145, 152 122 C 175 100, 175 62, 150 38 Z\" fill=\"url(#bulbShade)\" /> <path d=\"M 60 38 L 72 38 C 65 75, 65 115, 85 145 C 102 168, 102 182, 102 195 L 94 195 C 94 175, 85 160, 72 142 C 58 122, 58 80, 60 38 Z\" fill=\"url(#leftEdge)\" /> </g> <path d=\"M 85 67 C 81 63, 84 56, 91 53 C 97 50, 102 53, 102 58 C 102 63, 95 69, 89 70 C 87 70, 86 69, 85 67 Z\" fill=\"#FFFBE0\" opacity=\"0.85\" /> <ellipse cx=\"77\" cy=\"78\" rx=\"5\" ry=\"7\" transform=\"rotate(32 77 78)\" fill=\"#FFFBE0\" opacity=\"0.85\" /> <g> <path d=\"M 110 232 C 113 241, 120 245, 128 245 C 136 245, 143 241, 146 232 Z\" fill=\"url(#tipGrad)\" /> <path d=\"M 101 224 C 103 231, 112 235, 128 235 C 144 235, 153 231, 155 224 Z\" fill=\"url(#metalCapGrad)\" /> <path d=\"M 100 221.5 L 156 220 L 155 224.5 L 101 225.5 Z\" fill=\"#2A241E\" /> <path d=\"M 99.5 217 L 156.5 215.5 C 158 215.5, 158 220.5, 156.5 220.5 L 99.5 222 C 98 222, 98 217, 99.5 217 Z\" fill=\"url(#metalGrad)\" /> <path d=\"M 100 212.5 L 156 211 L 155.5 215.5 L 100.5 217 Z\" fill=\"#2A241E\" /> <path d=\"M 99.5 208 L 156.5 206.5 C 158 206.5, 158 211.5, 156.5 211.5 L 99.5 213 C 98 213, 98 208, 99.5 208 Z\" fill=\"url(#metalGrad)\" /> <path d=\"M 100 203.5 L 156 202 L 155.5 206.5 L 100.5 208 Z\" fill=\"#2A241E\" /> <path d=\"M 99.5 199 L 156.5 197.5 C 158 197.5, 158 202.5, 156.5 202.5 L 99.5 204 C 98 204, 98 199, 99.5 199 Z\" fill=\"url(#metalGrad)\" /> <path d=\"M 99 194.5 L 157 194.5 L 156.5 198 L 99.5 199.5 Z\" fill=\"url(#metalGrad)\" /> <path d=\"M 98.5 193.5 Q 128 196.5 157.5 193.5 L 157 195.5 Q 128 198 99 195.5 Z\" fill=\"#261D15\" /> </g> </svg>";
  const HOOK = "M 101.5 93.5 C 101.5 76.5, 112.5 66, 128 66 C 143.5 66, 154 76, 154 90.5 C 154 101.5, 148 107.5, 141 112.5 C 136.5 116, 135.5 118.5, 135.5 124.5 C 135.5 126.5, 134 128, 132 128 L 122.5 128 C 120.5 128, 119 126.5, 119 124.5 L 119 122 C 119 113.5, 122 108.5, 128.5 103.5 C 134 99.5, 137 96.5, 137 91 C 137 85, 133 81.5, 127.5 81.5 C 121.5 81.5, 118.5 85.5, 118.5 92.5 C 118.5 94.5, 117 96, 115 96 L 104 96 C 102.5 96, 101.5 95, 101.5 93.5 Z";
  async function mount(host, opts = {}) {
    const T = await import(SRC);
    // float: touch screens have no cursor to follow, so the model turns by itself (CSS adds the levitation)
    const s = { glow: 1, speed: 1, boost: 0, follow: true, light: false, arabic: false, yaw: 0, float: matchMedia('(hover: none)').matches, ...opts };
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ART); await img.decode();
    const canvas = (size, draw) => { const c = document.createElement('canvas'); c.width = c.height = size; draw(c.getContext('2d')); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t; };
    const art = canvas(1024, g => g.drawImage(img, 0, 0, 1024, 1024)); art.anisotropy = 4;

    const R = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    R.setPixelRatio(Math.min(devicePixelRatio, 2));
    R.domElement.style.cssText = 'position:absolute;left:-25%;top:-25%;width:150%;height:150%;max-width:none;pointer-events:none';
    host.appendChild(R.domElement);
    // orthographic, in SVG units: the front view lines up with the favicon
    const scene = new T.Scene(), cam = new T.OrthographicCamera(-132, 132, 132, -132, 1, 2000); cam.position.z = 600;
    const env = canvas(256, g => { g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256); g.filter = 'blur(10px)'; g.fillStyle = '#fff'; g.fillRect(150, 50, 24, 90); g.fillRect(60, 70, 12, 60); });
    env.mapping = T.EquirectangularReflectionMapping;

    const rig = new T.Group(), bulb = new T.Group(); rig.add(bulb); scene.add(rig);
    const V = (x, y) => new T.Vector2(x - 128, 128 - y);
    const bez = (...p) => new T.CubicBezierCurve(...p.map(q => new T.Vector2(q[0] - 128, 128 - q[1]))).getPoints(24);
    const project = geo => { const p = geo.attributes.position, uv = geo.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + 128) / 256, (p.getY(i) + 128) / 256); return geo; };
    const add = (geo, mat, parent = bulb) => { const m = new T.Mesh(geo, mat); parent.add(m); return m; };

    const skin = new T.MeshBasicMaterial({ map: art });
    const glassPts = [new T.Vector2(.01, -66),
      ...bez([152,194],[156,194],[158.5,193],[159,190]), ...bez([159,190],[160,180],[163,170],[169,161]),
      ...bez([169,161],[180,146],[196,130],[196,103]), ...bez([196,103],[196,66],[168,38],[128,38])];
    glassPts[glassPts.length - 1].x = .01;
    const glass = project(new T.LatheGeometry(glassPts, 96));
    add(glass, skin, rig);
    // gloss: reflections only, added on top so the favicon colors stay intact
    add(glass, new T.MeshStandardMaterial({ color: 0, roughness: .12, envMap: env, envMapIntensity: .5, transparent: true, blending: T.AdditiveBlending, depthWrite: false }), rig).scale.setScalar(1.003);
    const base = [[.01,245],[8,244],[15,240],[18,234],[24,233],[27,229],[27,222],[29.5,221],[29.5,217],[26,216],[26,213],[29.5,212],[29.5,208],[26,207],[26,204],[29.5,203],[29.5,199],[27,198.5],[29,197],[29,194],[.01,194]];
    add(project(new T.LatheGeometry(base.map(([r, y]) => new T.Vector2(r, 128 - y)), 64)), skin, rig);

    const flat = c => new T.MeshBasicMaterial({ color: c });
    const extrude = (shape, depth) => new T.ExtrudeGeometry(shape, { depth, bevelThickness: 3, bevelSize: 1.2, bevelOffset: -1.2, bevelSegments: 3, curveSegments: 24 });
    const roundRect = (x, y, w, h, r) => { const q = new T.Shape(); q.moveTo(x + r, y); q.lineTo(x + w - r, y); q.quadraticCurveTo(x + w, y, x + w, y + r); q.lineTo(x + w, y + h - r); q.quadraticCurveTo(x + w, y + h, x + w - r, y + h); q.lineTo(x + r, y + h); q.quadraticCurveTo(x, y + h, x, y + h - r); q.lineTo(x, y + r); q.quadraticCurveTo(x, y, x + r, y); return q; };

    // question mark: the exact favicon outline, extruded
    const hook = new T.Shape();
    HOOK.match(/[MCLZ][^MCLZ]*/g).forEach(cmd => {
      const n = (cmd.match(/-?[\d.]+/g) || []).map(Number), p = [];
      for (let i = 0; i < n.length; i += 2) p.push(V(n[i], n[i + 1]));
      if (cmd[0] === 'M') hook.moveTo(p[0].x, p[0].y); else if (cmd[0] === 'L') hook.lineTo(p[0].x, p[0].y); else if (cmd[0] === 'C') hook.bezierCurveTo(p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y);
    });
    const mark = new T.Group(); bulb.add(mark);
    const ink = [flat('#2c1d59'), flat('#160c36')], faces = [[], []];
    [hook, roundRect(-9, -24, 17, 17, 3)].forEach(q => {
      const front = add(extrude(q, 16), ink, mark); front.position.z = 62; faces[0].push(front);
      // a second mark on the back, so a full turn never shows a blank bulb
      const turned = new T.Group(); turned.rotation.y = Math.PI; mark.add(turned);
      add(extrude(q, 16), ink, turned).position.z = 62; faces[1].push(turned);
    });

    // nine rays, same size and angle as the favicon: [cx, cy, width, height, angle]
    const gold = [flat('#ffd500'), flat('#e59a00')];
    const rays = [[128,20,6,16,0],[174,29,6,16,30],[212,50.5,12,33,45],[227,102,30,12,0],[212,151.5,12,33,135],[44,151.5,12,33,-135],[29,102,30,12,0],[44,50.5,12,33,-45],[82,29,6,16,-30]].map(([x, y, w, h, a]) => {
      const m = add(extrude(roundRect(-w / 2, -h / 2, w, h, 3), 6), gold, rig);
      m.rotation.z = -a * Math.PI / 180; m.userData = { home: V(x, y), dir: V(x, y).sub(V(128, 103)).normalize() }; return m;
    });

    const haloTex = canvas(256, g => { const r = g.createRadialGradient(128, 128, 30, 128, 128, 128); r.addColorStop(0, 'rgba(255,190,20,.9)'); r.addColorStop(1, 'rgba(255,160,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); });
    const halo = new T.Sprite(new T.SpriteMaterial({ map: haloTex, depthWrite: false }));
    halo.position.set(0, 25, -200); rig.add(halo);

    // every tap adds its own burst; older ones keep flying
    const pick = a => a[Math.random() * a.length | 0];
    const glyphs = [['?', '#2c1d59'], ['?', '#f08c00'], ['?', '#7c4dff'], ['?', '#0ea5e9'], ['?', '#16a34a'], ['!', '#ef4444']].map(([ch, color]) => canvas(96, g => { g.font = '900 80px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 8; g.strokeStyle = '#fff'; g.strokeText(ch, 48, 50); g.fillStyle = color; g.fillText(ch, 48, 50); }));
    const parts = [];
    const drop = i => { const [p] = parts.splice(i, 1); scene.remove(p); p.material.dispose(); };
    let turnY = 0, spin = 0, spinGoal = 0, nextSpin = 4;
    let tx = 0, ty = 0, t = 0, last = performance.now(), flash = 0, raf = 0, seen = true, frames = 0, since = last, fps = 0;
    const clamp = T.MathUtils.clamp;
    const move = e => { const r = host.getBoundingClientRect(); tx = clamp((e.clientX - r.left - r.width / 2) / 500, -1, 1); ty = clamp((e.clientY - r.top - r.height / 2) / 500, -1, 1); };
    const tilt = e => { if (e.gamma == null) return; tx = clamp(e.gamma / 30, -1, 1); ty = clamp((e.beta - 45) / 40, -1, 1); };
    addEventListener('pointermove', move, { passive: true }); addEventListener('deviceorientation', tilt);
    host.addEventListener('click', () => { flash = 1; window.DeviceOrientationEvent?.requestPermission?.().catch(() => {}); s.onTap?.(); });
    function frame(now) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min((now - last) / 1000, .05); last = now;
      t += dt * s.speed; flash = Math.max(0, flash - dt * 1.2);
      if (++frames && now - since > 500) { fps = Math.round(frames * 1000 / (now - since)); frames = 0; since = now; }
      const power = s.glow * (1 + s.boost) + flash * 1.5, ease = 1 - Math.exp(-dt * 6);
      const idle = s.speed > 0; // false in High Performance Mode: still at rest, clicks still animate
      const sway = s.float ? Math.sin(t * .8) * .5 + tx * .25 : s.follow ? tx * .38 : Math.sin(t * .7) * .22;
      turnY += ((idle ? sway : 0) - turnY) * ease;
      if (idle && s.float && (nextSpin -= dt) <= 0) { spinGoal += Math.PI * 2; nextSpin = 8; }
      spin += (spinGoal - spin) * (1 - Math.exp(-dt * 2.2));
      if (Math.abs(spinGoal - spin) < .004) spin = spinGoal = 0; // whole turns: 0 looks the same
      bulb.rotation.y = turnY + spin + s.yaw;
      bulb.rotation.x += ((idle && s.follow ? ty * .18 : 0) - bulb.rotation.x) * ease;
      rig.rotation.z = -turnY * .15;
      // only the mark facing the viewer: the other would peek out past the glass
      const facing = Math.cos(bulb.rotation.y);
      faces.forEach((list, side) => list.forEach(m => { m.visible = (side ? -facing : facing) > -.1; }));
      rig.position.y = Math.sin(t * 1.6) * 3;
      rig.scale.setScalar(1 + Math.sin(flash * Math.PI) * .05);
      mark.scale.x = s.arabic ? -1 : 1;
      skin.color.setScalar(Math.min(1, .82 + power * .12));
      halo.material.opacity = Math.min(.9, power * (s.light ? .3 : .28)); halo.material.blending = s.light ? T.NormalBlending : T.AdditiveBlending;
      halo.scale.setScalar(200 + Math.min(power, 3) * 15 + Math.sin(t * 2.4) * 5);
      rays.forEach((m, i) => { const { home, dir } = m.userData, d = Math.sin(t * 3 + i * 1.3) * 2.5 + flash * 6; m.position.set(home.x + dir.x * d, home.y + dir.y * d, -3); m.scale.setScalar(Math.min(1.15, .6 + power * .4)); });
      for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i], u = p.userData; u.life -= dt; u.v.y -= dt * u.g; p.position.addScaledVector(u.v, dt); p.material.rotation += u.spin * dt; p.material.opacity = Math.min(1, u.life * 2); if (u.life <= 0) drop(i); }
      R.render(scene, cam);
      // nothing moving: stop drawing until a click, setting change or resize wakes the loop
      if (!idle && !parts.length && !flash && !spin && Math.abs(turnY) + Math.abs(bulb.rotation.x) < .002) { cancelAnimationFrame(raf); raf = 0; }
    }
    const sync = () => { const run = seen && !document.hidden; if (run && !raf) { last = since = performance.now(); frames = 0; raf = requestAnimationFrame(frame); } else if (!run && raf) { cancelAnimationFrame(raf); raf = 0; } };
    const io = new IntersectionObserver(e => { seen = e[0].isIntersecting; sync(); }); io.observe(host);
    const ro = new ResizeObserver(() => { const w = host.clientWidth * 1.5 || 1, h = host.clientHeight * 1.5 || 1; R.setSize(w, h, false); cam.top = 198; cam.bottom = -198; cam.left = -198 * w / h; cam.right = 198 * w / h; cam.updateProjectionMatrix(); sync(); }); ro.observe(host);
    document.addEventListener('visibilitychange', sync); sync();
    return {
      set: o => { Object.assign(s, o); sync(); },
      burst() {
        flash = 1;
        sync();
        const main = pick(glyphs), count = 6 + Math.random() * 8 | 0, aim = (Math.random() - .5) * 1.8, speed = 150 + Math.random() * 110, gravity = 60 + Math.random() * 80;
        for (let i = 0; i < count; i++) {
          if (parts.length >= 140) drop(0);
          const p = new T.Sprite(new T.SpriteMaterial({ map: i % 3 ? main : pick(glyphs), transparent: true, depthTest: false }));
          const a = aim + (Math.random() - .5) * 2.6, v = speed * (.5 + Math.random() * .7);
          p.position.set(0, 25, 120); p.scale.setScalar(34 + Math.random() * 30);
          p.userData = { life: .8 + Math.random() * .7, g: gravity, spin: (Math.random() - .5) * 5, v: new T.Vector3(Math.sin(a) * v, Math.cos(a) * v, 0) };
          scene.add(p); parts.push(p);
        }
      },
      stats: () => ({ fps: raf ? fps : 0, triangles: R.info.render.triangles }),
      destroy() { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); removeEventListener('pointermove', move); removeEventListener('deviceorientation', tilt); document.removeEventListener('visibilitychange', sync); R.dispose(); R.domElement.remove(); }
    };
  }
export { mount as mountBulb };
