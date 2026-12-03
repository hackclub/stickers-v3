// Low-poly globe: starts on Vermont, then flies a red line from Hack Club HQ in Vermont to roughly where the
// visitor is and stops there. Plays once, and only runs while it is on screen.
const HQ = [44.4, -73.2];
// used when the lookup is blocked or fails: one of these, picked at random
const ANYWHERE = [[51.5, -0.1], [-1.3, 36.8], [28.6, 77.2], [-23.5, -46.6], [-33.9, 151.2]];
const WAIT = 0.4, FLY = 3.4, LAND = 2; // seconds

const section = document.querySelector('.world');
const canvas = section.querySelector('canvas'), letter = section.querySelector('.letter'), place = section.querySelector('.place');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rad = Math.PI / 180;
const ease = (t) => t * t * (3 - 2 * t);
const point = ([lat, lon]) => [Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad), Math.cos(lat * rad) * Math.cos(lon * rad)];
const latLon = ([x, y, z]) => [Math.asin(y / Math.hypot(x, y, z)) / rad, Math.atan2(x, z) / rad];

const gl = canvas.getContext('webgl2', { antialias: true, alpha: true });

const vs = `#version 300 es
in vec3 p; in vec4 c; uniform vec2 uLook; uniform vec4 uAt; out vec4 vC; out vec3 vP;
void main() {
  vec3 q = p * uAt.w + uAt.xyz;
  float a = cos(uLook.y), b = sin(uLook.y);
  q = vec3(q.x * a - q.z * b, q.y, q.x * b + q.z * a);
  a = cos(uLook.x); b = sin(uLook.x);
  q = vec3(q.x, q.y * a - q.z * b, q.y * b + q.z * a);
  vC = c; vP = q;
  gl_Position = vec4(q.xy * 0.67, -q.z * 0.4, 1.0 - q.z * 0.16);
}`;
const fs = `#version 300 es
precision highp float; in vec4 vC; in vec3 vP; uniform float uFlat; out vec4 o;
void main() {
  if (uFlat > 1.5) { o = vec4(vC.rgb * vC.a, vC.a); return; } // coast shadow
  vec3 n = normalize(cross(dFdx(vP), dFdy(vP))); // one normal per face keeps it faceted
  vec3 v = normalize(vec3(0.0, 0.0, 6.25) - vP);
  float sun = max(dot(n, normalize(vec3(-0.45, 0.8, 0.55))), 0.0);
  vec3 col = vC.rgb * (0.5 + 0.62 * sun + 0.1 * n.z);
  // glossy paper: facets tilted towards the sky or away from you go pale
  float sheen = 0.42 * pow(1.0 - max(dot(n, v), 0.0), 2.2) + 0.3 * pow(sun, 5.0);
  col = mix(col, vec3(0.93, 0.97, 0.98), clamp(sheen, 0.0, 0.6) * smoothstep(-0.5, 0.35, n.y));
  o = vec4(mix(col, vC.rgb, uFlat), 1.0);
}`;

/** interleaved triangles: float position, then a solid colour set as a constant attribute */
function solid(tris) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tris.flat()), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  return { vao, count: tris.length };
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => v.map((c) => c / Math.hypot(...v));

/** angle between two places seen from the middle of the earth, in radians */
const apart = (from, to) => {
  const a = point(from), b = point(to);
  return Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
};
// within about 500 km of HQ the hop would be invisible, so the letter goes all the way round the world instead
const isNear = (to) => apart(HQ, to) < 500 / 6371;

/** great circle hop between two places, or the scenic route: once round eastwards */
function route(from, to) {
  const near = isNear(to), a = point(from), b = point(to);
  const angle = Math.max(0.02, apart(from, to));
  const lift = near ? 0.1 : 0.03 + 0.075 * angle;
  const at = (t) => {
    const r = 1.1 + lift * Math.sin(Math.PI * t);
    if (near) return point([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1] + 360) * t]).map((c) => c * r);
    const u = Math.sin((1 - t) * angle) / Math.sin(angle), v = Math.sin(t * angle) / Math.sin(angle);
    return a.map((c, i) => (c * u + b[i] * v) * r);
  };
  const SEG = near ? 220 : 72, R = 0.014, tris = [];
  const ring = (t) => {
    const p = at(t), up = unit(p), ahead = at(t + 0.001), behind = at(t - 0.001);
    const side = unit(cross(up, ahead.map((c, i) => c - behind[i])));
    return [0, 1, 2, 3, 4].map((k) => {
      const c = Math.cos((k / 5) * 2 * Math.PI) * R, s = Math.sin((k / 5) * 2 * Math.PI) * R;
      return p.map((v, i) => v + side[i] * c + up[i] * s);
    });
  };
  for (let i = 0, r0 = ring(0); i < SEG; i++) {
    const r1 = ring((i + 1) / SEG);
    for (let k = 0; k < 5; k++) {
      const n = (k + 1) % 5;
      tris.push(r0[k], r1[k], r1[n], r0[k], r1[n], r0[n]);
    }
    r0 = r1;
  }
  return { at, SEG, tube: solid(tris), from, to, fly: near ? FLY * 2 : FLY };
}

async function locate() {
  try {
    // rough position of the visitor's internet connection; we store nothing, and round it to a degree
    const r = await fetch('https://get.geojs.io/v1/ip/geo.json', { signal: AbortSignal.timeout(4000), referrerPolicy: 'no-referrer' });
    const { latitude, longitude, country_code, region } = await r.json();
    const to = [Math.round(latitude), Math.round(longitude)];
    if (!to.every(Number.isFinite)) throw 0;
    if (isNear(to)) {
      place.parentElement.textContent = "You're practically next door to Hack Club HQ in Vermont! So your stickers are taking the scenic route.";
    } else if (country_code === 'US') {
      // HQ is in the US too, so name the state; without one the sentence just ends in "you"
      if (region) place.textContent = region === 'District of Columbia' ? `the ${region}` : region;
    } else if (/^[A-Z]{2}$/.test(country_code)) {
      const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(country_code);
      place.textContent = /^(GB|NL|AE|PH|CZ|DO|BS|MV)$/.test(country_code) ? `the ${name}` : name;
    }
    return to;
  } catch {
    place.parentElement.textContent = 'From Hack Club HQ in Vermont to anywhere in the world.';
    return null;
  }
}

async function build() {
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.bindAttribLocation(prog, 0, 'p');
  gl.bindAttribLocation(prog, 1, 'c');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.enable(gl.DEPTH_TEST);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const u = (n) => gl.getUniformLocation(prog, n);
  const uLook = u('uLook'), uAt = u('uAt'), uFlat = u('uFlat');

  const [mesh, home] = await Promise.all([fetch('baked/globe.bin').then((r) => r.arrayBuffer()), locate()]);
  const [SOLID, SHADE] = new Uint32Array(mesh, 0, 2);
  const globe = gl.createVertexArray();
  gl.bindVertexArray(globe);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.SHORT, false, 12, 12);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 20);

  const X = [1, 0, 0], Y = [0, 1, 0], Zed = [0, 0, 1], neg = (v) => v.map((c) => -c);
  const dot = solid([X, neg(X)].flatMap((x) => [Y, neg(Y)].flatMap((y) => [Zed, neg(Zed)].flatMap((z) => [x, y, z]))));
  const hop = route(HQ, home ?? ANYWHERE[Math.floor(Math.random() * ANYWHERE.length)]);

  const draw = (t, lat, lon, pulse) => {
    const size = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 1.5));
    if (canvas.width !== size) canvas.width = canvas.height = size;
    gl.viewport(0, 0, size, size);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(uLook, lat * rad, lon * rad);
    gl.uniform1f(uFlat, 0);
    gl.uniform4f(uAt, 0, 0, 0, 1 / 16384);
    gl.bindVertexArray(globe);
    gl.drawArrays(gl.TRIANGLES, 0, SOLID);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.uniform1f(uFlat, 2);
    gl.drawArrays(gl.TRIANGLES, SOLID, SHADE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.uniform1f(uFlat, 0.7);
    gl.vertexAttrib3f(1, 0.925, 0.216, 0.314);
    gl.uniform4f(uAt, 0, 0, 0, 1);
    gl.bindVertexArray(hop.tube.vao);
    gl.drawArrays(gl.TRIANGLES, 0, Math.floor(t * hop.SEG) * 30);
    gl.bindVertexArray(dot.vao);
    for (const [p, r] of [[point(HQ), 0.05], [point(hop.to), 0.05 * pulse]]) {
      gl.uniform4f(uAt, ...p.map((c) => c * 1.1), r);
      gl.drawArrays(gl.TRIANGLES, 0, dot.count);
    }
    // the letter is a normal image pinned to the head of the line (same maths as the vertex shader)
    let [x, y, z] = hop.at(t);
    const cy = Math.cos(lon * rad), sy = Math.sin(lon * rad), cx = Math.cos(lat * rad), sx = Math.sin(lat * rad);
    [x, z] = [x * cy - z * sy, x * sy + z * cy];
    [y, z] = [y * cx - z * sx, y * sx + z * cx];
    const w = 1 - z * 0.16, half = canvas.clientWidth / 2;
    letter.style.transform = `translate(${half * (1 + (x * 0.67) / w)}px, ${half * (1 - (y * 0.67) / w)}px) translate(-50%, -60%) rotate(-8deg)`;
    letter.style.opacity = t > 0.01 && pulse <= 1 && z > 0 ? 1 : 0;
  };

  // everything on screen is a function of the clock, so it can pause, resume or redraw anywhere
  const DONE = WAIT + hop.fly + LAND;
  let clock = calm ? DONE : 0, last = 0, raf = 0;
  const render = () => {
    const t = ease(Math.min(1, Math.max(0, clock - WAIT) / hop.fly));
    const [lat, lon] = latLon(hop.at(t)); // the view follows the letter
    const landed = Math.max(0, clock - WAIT - hop.fly);
    draw(t, lat * 0.75, lon, landed ? 1.15 + 0.7 * Math.abs(Math.sin(landed * 4.5)) * Math.max(0, 1 - landed / LAND) : 0);
  };
  const frame = (now) => {
    const dt = now - last;
    if (dt >= 15) { // 60fps is plenty on faster displays
      last = now;
      clock = Math.min(DONE, clock + Math.min(dt, 50) / 1000);
      render();
    }
    raf = clock < DONE ? requestAnimationFrame(frame) : 0;
  };
  render();
  addEventListener('resize', render);
  return {
    start() {
      if (clock >= DONE || raf) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    },
    stop() {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}

// nothing loads, and no lookup happens, until the section is nearly on screen
if (gl) {
  let globe;
  new IntersectionObserver(([e], io) => {
    if (!e.isIntersecting) return;
    io.disconnect();
    globe = build();
    // it only plays once, so wait until most of it can be seen
    let seen = false;
    new IntersectionObserver(([v]) => {
      seen = v.intersectionRatio > 0.78 || (seen && v.isIntersecting); // once going, only pause off screen
      globe.then((g) => (seen ? g.start() : g.stop()));
    }, { threshold: [0, 0.8] }).observe(canvas);
  }, { rootMargin: '400px' }).observe(canvas);
}
