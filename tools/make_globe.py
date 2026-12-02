"""Bakes ../baked/globe.bin from land.geojson (Natural Earth, public domain). Needs Pillow.
python make_globe.py ../baked/globe.bin

A faceted ocean ball, with each continent laid on top as one slab: shared corners, a simplified real
coastline, and cliffs only at the coast. A soft shadow strip around the coasts comes last in the file.
Header: uint32 solid vertex count, uint32 shadow vertex count, uint32 0. Vertex: int16 x,y,z,0
(1.0 = 16384), uint8 r,g,b,a."""
import json, math, os, random, struct, sys
from PIL import Image, ImageDraw

random.seed(7)
here = os.path.dirname(os.path.abspath(__file__))
polys = []
for f in json.load(open(os.path.join(here, 'land.geojson')))['features']:
    g = f['geometry']
    polys += g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]

add = lambda a, b: tuple(x + y for x, y in zip(a, b))
sub = lambda a, b: tuple(x - y for x, y in zip(a, b))
mul = lambda a, k: tuple(x * k for x in a)
dot = lambda a, b: sum(x * y for x, y in zip(a, b))
cross = lambda a, b: (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
norm = lambda a: mul(a, 1 / math.sqrt(dot(a, a)))
def vec(lon, lat):
    a, b = math.radians(lat), math.radians(lon)
    return (math.cos(a) * math.sin(b), math.sin(a), math.cos(a) * math.cos(b))
def latlon(v): return math.degrees(math.asin(max(-1, min(1, v[1])))), math.degrees(math.atan2(v[0], v[2]))
deg = lambda a, b: math.degrees(math.acos(max(-1, min(1, dot(a, b)))))

W, H = 2880, 1440
mask = Image.new('1', (W, H)); dr = ImageDraw.Draw(mask)
for poly in polys:
    dr.polygon([((x + 180) / 360 * W, (90 - y) / 180 * H) for x, y in poly[0]], fill=1)
px = mask.load()
def is_land(v):
    la, lo = latlon(v)
    return bool(px[min(W - 1, int((lo + 180) / 360 * W)), min(H - 1, int((90 - la) / 180 * H))])

# ---- coastlines, simplified on the sphere; small islands dropped
def simplify(p, tol):
    if len(p) < 3: return p
    a, b = p[0], p[-1]
    n = cross(a, b); L = math.sqrt(dot(n, n))
    d = [abs(math.degrees(math.asin(max(-1, min(1, dot(q, n) / L))))) if L > 1e-6 else deg(a, q) for q in p]
    i = max(range(1, len(p) - 1), key=lambda k: d[k])
    return simplify(p[:i + 1], tol)[:-1] + simplify(p[i:], tol) if d[i] > tol else [a, b]
coast = []
for poly in polys:
    ring = [vec(x, y) for x, y in poly[0] if y > -89]
    mid = norm(tuple(sum(c) for c in zip(*ring)))
    size = max(deg(mid, q) for q in ring)
    if size < 2.6: continue
    tol = 1.5 if size > 12 else 0.8
    far = max(range(len(ring)), key=lambda k: deg(ring[0], ring[k]))
    s = simplify(ring[:far + 1], tol)[:-1] + simplify(ring[far:] + ring[:1], tol)[:-1]
    for a, b in zip(s, s[1:] + s[:1]):
        n = max(1, math.ceil(deg(a, b) / 5))
        coast += [norm(add(mul(a, 1 - k / n), mul(b, k / n))) for k in range(n)]
pts = []
for q in coast:
    if all(deg(q, r) > 1.1 for r in pts): pts.append(q)
n_coast = len(pts)

def scatter(existing, gap_old, gap_new, keep, tries=9000):
    new = []
    for _ in range(tries):
        z, a = random.uniform(-1, 1), random.uniform(0, 2 * math.pi); r = math.sqrt(1 - z * z)
        v = (r * math.cos(a), z, r * math.sin(a))
        if keep(v) and all(deg(v, q) > gap_old for q in existing) and all(deg(v, q) > gap_new for q in new): new.append(v)
    return new
inner = scatter(pts, 4.2, 8, is_land)
outer = scatter(pts, 4, 9, lambda v: not is_land(v))
pts += inner + outer

# ---- Delaunay triangles on a sphere are the faces of the convex hull
def hull(P):
    n = len(P)
    a = 0; b = max(range(n), key=lambda i: deg(P[0], P[i]))
    c = max(range(n), key=lambda i: dot(*(cross(sub(P[b], P[a]), sub(P[i], P[a])),) * 2))
    nn = cross(sub(P[b], P[a]), sub(P[c], P[a]))
    d = max(range(n), key=lambda i: abs(dot(nn, sub(P[i], P[a]))))
    o = mul(add(add(P[a], P[b]), add(P[c], P[d])), .25)
    F = {}
    def face(i, j, k):
        m = cross(sub(P[j], P[i]), sub(P[k], P[i]))
        if dot(m, sub(P[i], o)) < 0: j, k, m = k, j, mul(m, -1)
        F[(i, j, k)] = (m, dot(m, P[i]))
    for t in ((a, b, c), (a, b, d), (a, c, d), (b, c, d)): face(*t)
    for i in range(n):
        if i in (a, b, c, d): continue
        seen = [f for f, (m, w) in F.items() if dot(m, P[i]) > w + 1e-13]
        E = {e for f in seen for e in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0]))}
        for f in seen: del F[f]
        for u, v in E:
            if (v, u) not in E: face(u, v, i)
    return list(F)

tris = hull(pts)
def land_share(t):
    A, B, C = (pts[i] for i in t); n = hit = 0
    for i in range(1, 12):
        for j in range(1, 12 - i):
            n += 1; hit += is_land(norm(add(add(mul(A, i), mul(B, j)), mul(C, 12 - i - j))))
    return hit / n
land = {t for t in tris if land_share(t) > .5}

# ---- shape it
LAND, SEA = 1.055, 1.0
height = [LAND + (random.uniform(0, .012) if i < n_coast else random.uniform(.004, .032)) for i in range(len(pts))]
top = [mul(p, h) for p, h in zip(pts, height)]
foot = [mul(p, .97) for p in pts]
solid, shade = bytearray(), bytearray()
def put(buf, p, c, a=255): buf.extend(struct.pack('<4h4B', *(round(k * 16384) for k in p), 0, *(max(0, min(255, round(k))) for k in c), a))
def mix(a, b, t): return tuple(x + (y - x) * t for x, y in zip(a, b))

sea = scatter([], 0, 11, lambda v: True, 7000)
for t in hull(sea):
    c = mix((20, 160, 196), (112, 200, 222), random.random() ** 2.2)
    for i in t: put(solid, mul(sea[i], SEA), c)

out_dir = {}
edges = []
for t in land:
    c = mix((84, 184, 48), (168, 222, 130), random.random() ** 1.7)
    for i in t: put(solid, top[i], c)
    edges += [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]
E = set(edges)
coastal = [(a, b) for a, b in edges if (b, a) not in E]
for a, b in coastal:
    c = mix((26, 104, 44), (70, 160, 52), random.random())
    for p in (foot[a], foot[b], top[b], foot[a], top[b], top[a]): put(solid, p, c)
    n = norm(cross(sub(pts[b], pts[a]), add(pts[a], pts[b])))
    for i in (a, b): out_dir[i] = add(out_dir.get(i, (0, 0, 0)), n)
R = 1.004
def rim(i, w):
    d = out_dir[i]
    if dot(d, d) < 1e-6: d = (0, 0, 0)
    else: d = norm(d)
    return mul(norm(add(pts[i], mul(d, w))), R)
for a, b in coastal:
    q = [(mul(pts[a], R), 115), (mul(pts[b], R), 115), (rim(b, .06), 0), (rim(a, .06), 0)]
    for k in (0, 1, 2, 0, 2, 3): put(shade, q[k][0], (6, 40, 66), q[k][1])
n1, n2 = len(solid) // 12, len(shade) // 12
open(sys.argv[1], 'wb').write(struct.pack('<3I', n1, n2, 0) + solid + shade)
print('coast points', n_coast, 'land faces', len(land), 'sea faces', 2 * len(sea) - 4, 'vertices', n1, n2, 'KB', (n1 + n2) * 12 // 1024)
