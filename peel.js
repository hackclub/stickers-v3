// Loaded by main.js the first time a mouse moves. Phones never load it.
import { vert, frag } from './shaders.js';
import { $, clamp, lerp, ease, follow, calm, laptop, lid, spin, at, spun, spinning, lidMatrix } from './main.js';

// ---------- peelable stickers: plain images, until you touch one ----------
const HOLO = new Set(['sprig-holographic', 'ruby-263', 'tamagotchi-sticker']);
const VIEW = 560; // css size of the one WebGL canvas, which only ever draws one sticker
const peel = (() => {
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

// ---------- title letters and logo: picked up and put down whole, no curl ----------
const title = $('h1');
let letter = null, letterTop = 10;
function pickUp(el, e) {
  const [x, y = 0] = (el.style.translate || '0 0').split(' ').map(parseFloat);
  // kept in em, so a moved letter stays put relative to the title when the window is resized
  letter = { el, em: parseFloat(getComputedStyle(title).fontSize), x, y, fromX: e.pageX, fromY: e.pageY };
  el.style.zIndex = ++letterTop;
  el.classList.add('up');
  title.classList.add('loose');
  document.body.classList.add('grabbing');
}
function carry(e) {
  const { el, em, x, y, fromX, fromY } = letter;
  el.style.translate = `${(x + (e.pageX - fromX) / em).toFixed(4)}em ${(y + (e.pageY - fromY) / em).toFixed(4)}em`;
}
function putDown() {
  if (!letter) return;
  letter.el.classList.remove('up');
  letter = null;
  document.body.classList.remove('grabbing');
}

addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || e.button !== 0 || isUi(e.target)) return;
  const el = e.target.closest('.word b, .logo');
  // a sticker lying on top of a letter comes off first
  if (grab(e.clientX, e.clientY)) e.preventDefault();
  else if (el && !landing) {
    e.preventDefault();
    pickUp(el, e);
  }
});
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || !peel) return;
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  if (letter) return carry(e);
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
const letGo = () => {
  release();
  putDown();
};
addEventListener('pointerup', (e) => e.pointerType !== 'touch' && letGo());
addEventListener('pointercancel', letGo);
addEventListener('blur', letGo);
addEventListener('scroll', () => active && start(), { passive: true });
