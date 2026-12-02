import { vert, frag } from './shaders.js';

const $ = (q) => document.querySelector(q);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const follow = (rate, dt) => 1 - Math.exp(-rate * dt);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
// phones get two still photos of the laptop instead of the turn, and no peeling (see the css)
const wide = matchMedia('(min-width: 761px)');

// ---------- background clouds: a small wrapping tile, repeated 3 x 3 and stretched by css ----------
{
  const tile = new Image();
  tile.onload = () => {
    for (const cv of document.querySelectorAll('.clouds canvas')) {
      cv.width = cv.height = tile.width * 3;
      const c = cv.getContext('2d');
      c.fillStyle = c.createPattern(tile, 'repeat');
      c.fillRect(0, 0, cv.width, cv.height);
    }
  };
  tile.src = 'baked/cloud.webp';
}

// ---------- laptop: a pre-rendered turn, scrubbed like a video by the scroll position ----------
const laptop = $('#laptop'), lid = $('#lid'), spinCanvas = $('#spin');
const spin = await (await fetch('baked/spin.json')).json(); // per frame: what part of the picture it covers, and where the lid's corners are
const END = spin.frames.length - 1;
let at = END, spun = true, spinning = false; // spun: screen towards you

/** matrix that maps a w x h box onto four points (top left, top right, bottom right, bottom left) */
function quadMatrix(w, h, q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det, k = (dx1 * dy3 - dx3 * dy1) / det;
  return new DOMMatrix([
    (x1 - x0 + g * x1) / w, (y1 - y0 + g * y1) / w, 0, g / w,
    (x3 - x0 + k * x3) / h, (y3 - y0 + k * y3) / h, 0, k / h,
    0, 0, 1, 0, x0, y0, 0, 1
  ]);
}
let lidMatrix = new DOMMatrix();

function pin(el, w, h, quad) {
  el.style.visibility = quad ? 'visible' : 'hidden';
  if (!quad || !laptop.offsetWidth) return null;
  const m = quadMatrix(w, h, quad.map(([x, y]) => [x * laptop.offsetWidth, y * laptop.offsetHeight]));
  el.style.transform = m;
  return m;
}

// Every frame stays in memory as a small compressed file. Only those near the current one, plus every
// eighth as a fallback for big jumps, are kept decoded.
const files = [], pictures = new Map(), decoding = new Set();
const NEAR = 9, SPARSE = 8;
let ready = false, size = 1;
async function decode(i) {
  if (i < 1 || i >= END || pictures.has(i) || decoding.has(i)) return;
  decoding.add(i);
  const w = Math.round(spin.frames[i].crop[2] * spin.width * size);
  const picture = await createImageBitmap(files[i], size < 0.95 ? { resizeWidth: w, resizeQuality: 'medium' } : {});
  decoding.delete(i);
  if (i % SPARSE && Math.abs(i - at) > NEAR + 4) return picture.close(); // already moved on
  pictures.set(i, picture);
  if (i === at) paint();
}
function tend() {
  for (let d = 0; d <= NEAR; d++) {
    decode(at - d);
    decode(at + d);
  }
  for (const [i, p] of pictures) {
    if (i % SPARSE === 0 || Math.abs(i - at) <= NEAR + 4) continue;
    p.close();
    pictures.delete(i);
  }
}
function paint() {
  let best = -1;
  for (const i of pictures.keys()) if (best < 0 || Math.abs(i - at) < Math.abs(best - at)) best = i;
  if (best < 0) return;
  const c = spinCanvas.getContext('2d'), W = spinCanvas.width, H = spinCanvas.height, [x, y, w, h] = spin.frames[best].crop;
  c.clearRect(0, 0, W, H);
  c.drawImage(pictures.get(best), Math.round(x * W), Math.round(y * H), Math.round(w * W), Math.round(h * H));
}
function showFrame(i) {
  at = i;
  const pose = i === 0 ? 'front' : i === END ? 'back' : 'mid';
  if (ready) tend();
  if (pose === 'mid') paint();
  if (laptop.dataset.pose !== pose) laptop.dataset.pose = pose;
  // the lid layer only matters if somebody has stuck something on it
  if (i === 0 || lid.childElementCount) lidMatrix = pin(lid, 900, 590, spin.frames[i].lid) ?? lidMatrix;
}

// ---------- the turn follows the scroll: 0 with the tutorial centred, 1 with the lid step centred ----------
const lidStep = document.querySelectorAll('.how article')[1];
let turn = 0, speed = 0, lastTick = 0;
const wanted = () => {
  const t = clamp(1 - lidStep.getBoundingClientRect().top / innerHeight, 0, 1);
  // rest exactly on a frame, so it is always sharp once it stops
  return calm ? Math.round(t) : Math.round(t * END) / END;
};
function setTurn(t) {
  turn = t;
  laptop.style.setProperty('--turn', t.toFixed(4));
  // until the in-between frames have arrived, just show whichever side is nearer
  const f = ready ? Math.round((1 - t) * END) : t < 0.5 ? END : 0;
  if (f === at) return;
  showFrame(f);
  spun = f !== 0;
}
// The laptop has weight: a critically damped spring pulls it towards the scroll position, so it eases
// into moving, carries on a little after you stop, and never wobbles.
const PULL = 16;
function chase(now) {
  const goal = wanted(), dt = clamp((now - lastTick) / 1000, 0, 0.05); // a frame's timestamp can predate the scroll event
  lastTick = now;
  const off = turn - goal, push = (speed + PULL * off) * dt, fade = Math.exp(-PULL * dt);
  speed = (speed - PULL * push) * fade;
  let next = clamp(goal + (off + push) * fade, 0, 1);
  if (calm || (Math.abs(next - goal) < 0.0008 && Math.abs(speed) < 0.01)) {
    next = goal;
    speed = 0;
  }
  setTurn(next);
  spinning = next !== goal;
  if (spinning) requestAnimationFrame(chase);
}
function onScroll() {
  if (!wide.matches || spinning || wanted() === turn) return;
  spinning = true;
  lastTick = performance.now();
  requestAnimationFrame(chase);
}
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', () => showFrame(at));
showFrame(END);
setTurn(wanted());

// the in-between frames are only needed once someone scrolls, so they wait for the page to settle
const idle = window.requestIdleCallback ?? ((f) => setTimeout(f, 300));
const loadSpin = () => idle(async () => {
  const got = await Promise.all(spin.frames.map(async (_, i) => (i && i < END ? (await fetch(`baked/spin-${i}.webp`)).blob() : null)));
  files.push(...got);
  // decode no bigger than this screen can show
  size = Math.min(1, (laptop.offsetWidth * Math.min(devicePixelRatio, 2)) / spin.width);
  spinCanvas.width = Math.round(spin.width * size);
  spinCanvas.height = Math.round(spin.height * size);
  const sparse = [];
  for (let i = SPARSE; i < END; i += SPARSE) sparse.push(decode(i));
  await Promise.all(sparse);
  ready = true;
  tend();
  setTurn(wanted());
});
const startSpin = () => {
  if (wide.matches) loadSpin();
  else wide.addEventListener('change', loadSpin, { once: true }); // e.g. a tablet turned on its side
};
if (document.readyState === 'complete') startSpin();
else addEventListener('load', startSpin);

// ---------- header video ----------
{
  const video = $('.video'), id = video.dataset.youtube;
  if (id) video.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0" title="Hack Club Stickers video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
}

// ---------- mailer: opens, loads, shuts, gets stamped, turns over, flies off, arrives ----------
{
  const mail = $('.mail');
  const scenes = [[400, 'open'], [1100, 'loading'], [4600, 'shut'], [5400, 'stamped'], [6300, 'turned'], [8000, 'flying'], [9400, 'sent']];
  let timers = [];
  const play = () => {
    timers.forEach(clearTimeout);
    mail.classList.remove(...scenes.map((s) => s[1]));
    if (calm) return mail.classList.add('shut', 'turned');
    void mail.offsetWidth; // restart the css animations
    timers = scenes.map(([ms, name]) => setTimeout(() => mail.classList.add(name), ms));
  };
  $('#resend').addEventListener('click', play);
  new IntersectionObserver(([e], io) => {
    if (e.intersectionRatio < 0.83) return;
    io.disconnect();
    play();
  }, { threshold: 0.85, rootMargin: '0px 0px -15% 0px' }).observe($('.mailer')); // once the laptop is mostly gone
}

// ---------- peelable stickers: plain images, until you touch one ----------
const HOLO = new Set(['sprig-holographic', 'ruby-263', 'tamagotchi-sticker']);
const VIEW = 560; // css size of the one WebGL canvas, which only ever draws one sticker
const peel = (() => {
  if (!wide.matches || !matchMedia('(hover: hover)').matches) return null;
  const canvas = $('#peel');
  const gl = canvas.getContext('webgl', { antialias: true, alpha: true });
  if (!gl) return null;
  const dpr = Math.min(devicePixelRatio, 2);
  canvas.width = canvas.height = VIEW * dpr;
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const N = 32, verts = [], index = [];
  for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) verts.push(x / N - 0.5, y / N - 0.5);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const a = y * (N + 1) + x, b = a + N + 1;
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.viewport(0, 0, canvas.width, canvas.height);
  const loc = new Map();
  const set = (name, ...v) => {
    if (!loc.has(name)) loc.set(name, gl.getUniformLocation(prog, name));
    gl[`uniform${v.length}f`](loc.get(name), ...v);
  };
  const turn = gl.getUniformLocation(prog, 'uTurn');
  const textures = new Map();

  return {
    canvas,
    draw(s) {
      if (!textures.has(s)) {
        // WebGL 1 mipmaps need a power of two
        const c = document.createElement('canvas');
        c.width = c.height = 512;
        c.getContext('2d').drawImage(s.img, 0, 0, 512, 512);
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        textures.set(s, t);
      }
      gl.bindTexture(gl.TEXTURE_2D, textures.get(s));
      const diag = Math.hypot(s.w, s.h);
      set('uView', VIEW / 2, VIEW / 2);
      set('uSize', s.w, s.h);
      set('uHinge', s.hx, s.hy);
      set('uHalf', s.edge);
      set('uCurl', s.curl);
      set('uSpread', s.spread);
      set('uRadius', diag * (0.025 + s.curl * 0.13)); // a small peel curls tightly, a big one loosely
      set('uLift', diag * 0.2);
      set('uShift', 3 + s.spread * 12, -4 - s.spread * 26);
      set('uBlur', 2 + s.spread * 2);
      set('uDark', 0.5 - s.spread * 0.16);
      set('uLight', (s.x / innerWidth) * 2 - 1, 1 - (s.y / innerHeight) * 2);
      set('uHolo', s.holo ? clamp(s.curl * 5, 0, 1) : 0);
      // spin flat (css angles run clockwise), then lean into the movement
      const cz = Math.cos(-s.r), sz = Math.sin(-s.r), cx = Math.cos(s.lx), sx = Math.sin(s.lx), cy = Math.cos(s.ly), sy = Math.sin(s.ly);
      gl.uniformMatrix3fv(turn, false, [
        cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz,
        -cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz,
        sy, -sx * cy, cx * cy
      ]);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (let pass = 0; pass < 3; pass++) {
        set('uPass', pass);
        gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0);
      }
      canvas.style.transform = `translate(${s.x - VIEW / 2}px, ${s.y - VIEW / 2}px)`;
    },
    clear() { gl.clear(gl.COLOR_BUFFER_BIT); }
  };
})();

const desk = $('#desk'); // anything dropped off the laptop lands here, in page coordinates
const stickers = [...document.querySelectorAll('.live')].map((img, i) => ({
  img, order: i, holo: HOLO.has(img.dataset.name), r: (parseFloat(img.dataset.r) * Math.PI) / 180, alpha: null,
  x: 0, y: 0, w: 0, h: 0, hx: 1, hy: 0, edge: 1, curl: 0, curlTo: 0, spread: 0, lx: 0, ly: 0
}));
let top = stickers.length;
let active = null, held = false, landing = null;
const pointer = { x: 0, y: 0, dx: 0, dy: 0 };

/** current centre (viewport px) and size of a resting sticker */
function measure(s) {
  const b = s.img.getBoundingClientRect();
  s.x = b.left + b.width / 2;
  s.y = b.top + b.height / 2;
  const k = s.img.parentElement === lid ? lidScale() : 1;
  s.w = s.img.offsetWidth * k;
  s.h = s.img.offsetHeight * k;
}
const lidScale = () => ((spin.frames[0].lid[1][0] - spin.frames[0].lid[0][0]) * laptop.offsetWidth) / 900;

function alphaOf(s) {
  if (!s.alpha && s.img.complete && s.img.naturalWidth) {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(s.img, 0, 0, 32, 32);
    s.alpha = ctx.getImageData(0, 0, 32, 32).data;
  }
  return s.alpha;
}

/** topmost sticker with ink under the point, and the point in that sticker's own axes (y up) */
function pick(px, py) {
  let best = null;
  // placed stickers are drawn above the piles, whatever was touched last
  const rank = (s) => s.order + (s.img.parentElement === desk ? 1e6 : 0);
  for (const s of stickers) {
    if ((best && rank(best.s) > rank(s)) || (spun && s.img.parentElement === lid)) continue;
    measure(s);
    const dx = px - s.x, dy = py - s.y, c = Math.cos(s.r), n = Math.sin(s.r);
    const x = dx * c + dy * n, y = dx * n - dy * c;
    const u = x / s.w + 0.5, v = 0.5 - y / s.h;
    if (u < 0 || u >= 1 || v < 0 || v >= 1 || !alphaOf(s)) continue;
    if (s.alpha[(Math.floor(v * 32) * 32 + Math.floor(u * 32)) * 4 + 3] < 90) continue;
    best = { s, x, y };
  }
  return best;
}

function lift({ s, x, y }) {
  if (active === s) return;
  if (active) settle(active);
  active = s;
  measure(s);
  s.order = ++top;
  s.img.style.zIndex = s.order;
  const d = Math.hypot(x, y) || 1;
  s.hx = x / d;
  s.hy = y / d;
  // start at the die-cut edge, not the corner of the transparent box around it
  s.edge = 1;
  for (let i = 0; i < 1024; i++) {
    if (s.alpha[i * 4 + 3] < 90) continue;
    s.edge = Math.max(s.edge, (((i % 32) + 0.5) / 32 - 0.5) * s.w * s.hx + (0.5 - (Math.floor(i / 32) + 0.5) / 32) * s.h * s.hy);
  }
  s.edge += 2;
  peel.draw(s);
  s.img.style.opacity = 0;
  start();
}

function settle(s) {
  s.img.style.opacity = '';
  s.curl = s.curlTo = s.spread = s.lx = s.ly = 0;
  if (landing) land(s);
  peel.clear();
  active = null;
}

function release() {
  if (!held) return;
  held = false;
  document.body.classList.remove('grabbing');
  const s = active;
  s.curlTo = 0;
  // does its centre sit on the lid?
  const box = laptop.getBoundingClientRect(), k = box.width / laptop.offsetWidth;
  const p = new DOMPoint((s.x - box.left) / k, (s.y - box.top) / k).matrixTransform(lidMatrix.inverse());
  const x = p.x / p.w, y = p.y / p.w;
  landing = !spun && at === 0 && x > 0 && x < 900 && y > 0 && y < 590 ? { parent: lid, x, y } : { parent: desk };
}

function land(s) {
  const { parent, x, y } = landing;
  landing = null;
  const css = s.img.style;
  if (parent === lid) {
    const k = lidScale(), w = s.w / k, h = s.h / k;
    Object.assign(css, { width: `${w}px`, left: `${clamp(x, w / 2, 900 - w / 2)}px`, top: `${clamp(y, h / 2, 590 - h / 2)}px` });
  } else {
    const o = desk.getBoundingClientRect();
    Object.assign(css, { width: `${s.w}px`, left: `${s.x - o.left}px`, top: `${s.y - o.top}px` });
  }
  css.bottom = css.right = 'auto';
  css.translate = '-50% -50%';
  parent.append(s.img);
  if (calm || s.y > $('.faq').getBoundingClientRect().top) return; // no ripple on the dark section
  const ring = document.createElement('div');
  ring.className = 'ripple';
  ring.style.left = `${s.x}px`;
  ring.style.top = `${s.y + scrollY}px`;
  ring.addEventListener('animationend', () => ring.remove());
  $('#ripples').append(ring);
}

// runs only while a sticker is moving
let running = false, last = 0;
function start() {
  if (running) return;
  running = true;
  last = performance.now();
  requestAnimationFrame(tick);
}
function tick(now) {
  const s = active;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!s) return void (running = false);
  s.curl = lerp(s.curl, s.curlTo, follow(10, dt));
  s.spread = lerp(s.spread, held ? 1 : 0, follow(held ? 8 : 11, dt));
  if (held) {
    const tx = pointer.x + pointer.dx, ty = pointer.y + pointer.dy;
    const vx = tx - s.x, vy = ty - s.y;
    // the sticker resists until enough of it has come unstuck
    const free = follow(26 * ease(clamp(s.spread * 1.5, 0, 1)), dt);
    s.x += vx * free;
    s.y += vy * free;
    s.ly = lerp(s.ly, clamp(vx / 150, -1, 1) * 0.5, follow(9, dt));
    s.lx = lerp(s.lx, clamp(vy / 150, -1, 1) * 0.5, follow(9, dt));
  } else {
    if (!landing) measure(s); // hovering: keep up with scroll
    s.lx = lerp(s.lx, 0, follow(14, dt));
    s.ly = lerp(s.ly, 0, follow(14, dt));
  }
  if (!held && s.curlTo === 0 && s.curl < 0.015 && s.spread < 0.04) {
    settle(s);
    running = false;
    return;
  }
  peel.draw(s);
  // a hovered sticker that has finished lifting can wait for the next event
  if (!held && !landing && s.curlTo > 0 && Math.abs(s.curl - s.curlTo) < 0.001) return void (running = false);
  requestAnimationFrame(tick);
}

const isUi = (el) => el instanceof Element && el.closest('a, button, input, form, .video, details');

function grab(x, y) {
  if (!peel || landing) return false;
  const hit = pick(x, y);
  if (!hit) return false;
  lift(hit);
  held = true;
  active.curlTo = 0.42;
  Object.assign(pointer, { x, y, dx: active.x - x, dy: active.y - y });
  document.body.classList.add('grabbing');
  start();
  return true;
}

addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || e.button !== 0 || isUi(e.target)) return;
  if (grab(e.clientX, e.clientY)) e.preventDefault();
});
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || !peel) return;
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  if (held || landing || spinning) return;
  const hit = isUi(e.target) ? null : pick(e.clientX, e.clientY);
  document.body.classList.toggle('grab', !!hit);
  // stickers on the laptop can be moved but do not curl on hover
  const s = hit && hit.s.img.parentElement !== lid ? hit.s : null;
  if (s) {
    lift(hit);
    s.curlTo = 0.2;
    start();
  } else if (active) {
    active.curlTo = 0;
    start();
  }
}, { passive: true });
addEventListener('pointerup', (e) => e.pointerType !== 'touch' && release());
addEventListener('blur', release);
addEventListener('scroll', () => active && start(), { passive: true });
