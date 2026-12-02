// Page curl from github.com/EDRipper/peeling-demo: a hinge sweeps in from the grabbed edge and
// everything past it wraps around a cylinder. uSpread then lifts the rest of the sticker in a wave.
// Units are css pixels around the middle of the canvas; uPass 0 = shadow, 1 = printed side, 2 = adhesive side.
export const vert = `
  precision highp float;
  attribute vec2 p;
  uniform vec2 uSize, uHinge, uView, uShift;
  uniform mat3 uTurn;
  uniform float uCurl, uSpread, uHalf, uRadius, uLift, uPass;
  varying vec2 vUv;
  varying vec3 vN;
  varying float vSide;

  void main() {
    vUv = p + 0.5;
    vec3 q = vec3(p * uSize, 0.0);
    vec3 n = vec3(0.0, 0.0, 1.0);
    if (uPass < 0.5) {
      vUv = p * 1.3 + 0.5;
      q = vec3(q.xy * 1.3, 0.0);
    } else {
      float across = dot(q.xy, uHinge);
      float hinge = mix(uHalf, -uHalf, uCurl);
      float along = across - hinge;
      float start = (1.0 - (across / uHalf + 1.0) * 0.5) * 0.6;
      float rise = smoothstep(start, start + 0.4, uSpread) * uLift;
      if (along > 0.0) {
        // past the bend the flap carries on straight, folded back over the sticker
        float t = min(along / uRadius, 2.75);
        float flap = along - t * uRadius;
        q = vec3(q.xy + (hinge + uRadius * sin(t) + flap * cos(t) - across) * uHinge, uRadius * (1.0 - cos(t)) + flap * sin(t));
        n = vec3(-sin(t) * uHinge, cos(t));
      }
      q.z += rise;
    }
    vSide = n.z;
    vN = uTurn * n;
    q = uTurn * q;
    if (uPass < 0.5) q = vec3(q.xy + uShift, 0.0);
    gl_Position = vec4(q.xy / uView, 0.0, 1.0 - q.z / 1500.0);
  }
`;

export const frag = `
  precision highp float;
  uniform sampler2D uMap;
  uniform vec2 uLight;
  uniform float uHolo, uPass, uBlur, uDark;
  varying vec2 vUv;
  varying vec3 vN;
  varying float vSide;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float tap(vec2 p) {
    vec2 inside = step(vec2(0.0), p) * step(p, vec2(1.0));
    return texture2D(uMap, p, uBlur).a * inside.x * inside.y;
  }
  void main() {
    if (uPass < 0.5) {
      vec2 r = vec2(0.009, -0.009) * uBlur;
      float a = (tap(vUv + r.xx) + tap(vUv + r.xy) + tap(vUv + r.yx) + tap(vUv + r.yy)) * 0.25 * uDark;
      gl_FragColor = vec4(vec3(0.04, 0.05, 0.09) * a, a);
      return;
    }
    bool adhesive = uPass > 1.5;
    if (adhesive == (vSide >= 0.0)) discard;
    vec4 c = texture2D(uMap, vUv);
    vec3 N = normalize(vN), col;
    if (adhesive) {
      col = vec3(0.94, 0.95, 0.97) * (0.66 + 0.32 * clamp(dot(-N, normalize(vec3(0.25, 0.55, 1.0))), 0.0, 1.0));
    } else {
      col = c.rgb * mix(0.62, 1.0, smoothstep(0.1, 0.95, N.z));
      if (uHolo > 0.0) {
        float phase = dot(vUv, vec2(1.3, 0.9)) + dot(N.xy, vec2(2.2, 1.7)) + dot(uLight, vec2(0.8, 0.6));
        vec3 rainbow = 0.5 + 0.5 * cos(6.2831 * (phase + vec3(0.0, 0.33, 0.67)));
        vec2 cell = floor(vUv * 64.0);
        float glint = step(0.93, hash(cell)) * pow(0.5 + 0.5 * sin(hash(cell + 7.0) * 40.0 + phase * 22.0), 6.0);
        vec3 screened = 1.0 - (1.0 - col) * (1.0 - rainbow * 0.55);
        col = mix(col, screened * mix(vec3(1.0), rainbow, 0.35), 0.62 * uHolo) + glint * 0.5 * uHolo;
      }
    }
    gl_FragColor = vec4(col * c.a, c.a);
  }
`;
