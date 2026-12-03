/**
 * Terrace mesher: turns a grid of height indices into one watertight, consistently oriented solid.
 *
 * Every grid cell is a column from z=0 up to zs[H[cell]]. The surface is built from
 *  - top faces: one strip per horizontal run of equal cells, zipped between the vertex chains of its two edges
 *  - vertical walls wherever neighbouring cells (or the outside) differ, split at every intermediate height
 *    present at their corners so no T-junctions are created
 *  - a bottom fan at z=0
 * Every edge is shared by exactly two triangles. Diagonal-only contacts ("pinches") would make non-manifold
 * edges, so fixPinches() removes them first by raising one cell.
 */

export interface Mesh {
  positions: Float32Array // xyz triples, mm
  triangles: Uint32Array // vertex index triples, CCW seen from outside
}

/**
 * Keep-mask for a rounded rectangular footprint: 1 = keep, 0 = drop (a corner cell outside the
 * quarter-circle). Returns null when radiusCells <= 0 (nothing to round). A cell is dropped when its
 * centre lies inside a corner square AND farther than radiusCells from that corner's arc centre.
 * The arc is convex, so the kept region stays simply-connected and monotone-stepped.
 */
export function cornerMask(cols: number, rows: number, radiusCells: number): Uint8Array | null {
  const r = Math.min(radiusCells, cols / 2, rows / 2)
  if (r <= 0) return null
  const r2 = r * r
  const keep = new Uint8Array(cols * rows).fill(1)
  // arc centres, one per corner, inset by r from each corner of the footprint
  const arcs = [
    [r, r],
    [cols - r, r],
    [r, rows - r],
    [cols - r, rows - r],
  ]
  for (let y = 0; y < rows; y++) {
    const cy = y + 0.5
    for (let x = 0; x < cols; x++) {
      const cx = x + 0.5
      for (const [ax, ay] of arcs) {
        const inX = ax < cols / 2 ? cx < ax : cx > ax
        const inY = ay < rows / 2 ? cy < ay : cy > ay
        if (inX && inY) {
          const dx = cx - ax,
            dy = cy - ay
          if (dx * dx + dy * dy > r2) keep[y * cols + x] = 0
          break
        }
      }
    }
  }
  return keep
}

/** Raise cells until no 2×2 block has two diagonal cells both strictly above the other two. Mutates H. */
export function fixPinches(H: Uint8Array, cols: number, rows: number): number {
  let changed = 0
  for (let pass = 0; pass < 50; pass++) {
    let c = 0
    for (let y = 0; y < rows - 1; y++) {
      const o = y * cols,
        p = o + cols
      for (let x = 0; x < cols - 1; x++) {
        const a = H[o + x],
          b = H[o + x + 1],
          cc = H[p + x],
          d = H[p + x + 1]
        if (Math.min(a, d) > Math.max(b, cc)) {
          const t = Math.min(a, d)
          if (b >= cc) H[o + x + 1] = t
          else H[p + x] = t
          c++
        } else if (Math.min(b, cc) > Math.max(a, d)) {
          const t = Math.min(b, cc)
          if (a >= d) H[o + x] = t
          else H[p + x + 1] = t
          c++
        }
      }
    }
    changed += c
    if (!c) break
  }
  return changed
}

class Grow<T extends Float32Array | Uint32Array> {
  n = 0
  arr: T
  private make: (n: number) => T
  constructor(make: (n: number) => T, cap: number) {
    this.make = make
    this.arr = make(cap)
  }
  push3(a: number, b: number, c: number) {
    if (this.n + 3 > this.arr.length) {
      const next = this.make(this.arr.length * 2)
      next.set(this.arr)
      this.arr = next
    }
    this.arr[this.n++] = a
    this.arr[this.n++] = b
    this.arr[this.n++] = c
  }
  done(): T {
    return this.arr.slice(0, this.n) as T
  }
}

/**
 * @param H height index per cell (row-major, row 0 = top of the image), values 1..zs.length-1
 * @param zs z in mm for each height index; zs[0] must be 0 (the bed)
 * @param pitch cell size in mm
 */
export function terraceMesh(
  H: Uint8Array,
  cols: number,
  rows: number,
  zs: number[],
  pitch: number,
): Mesh {
  // H is a Uint8Array of height indices, so at most 256 distinct heights (0 = bed). Relief uses a
  // handful; a lithophane terraces one level per printed layer (tens of them), hence no 15-height cap.
  if (zs.length > 256) throw new Error('at most 255 heights')
  const pos = new Grow((n) => new Float32Array(n), 1 << 20)
  const tri = new Grow((n) => new Uint32Array(n), 1 << 21)
  const vmap = new Map<number, number>()
  const W1 = cols + 1
  // Pack the vertex-dedup key as (corner index)·heightBase + height; heightBase must exceed the max
  // height index so distinct (corner, height) pairs never collide. zs.length is that bound. (Named
  // distinctly from the loop-local `B` slice vars below, which mean something else entirely.)
  const heightBase = zs.length

  const vert = (x: number, y: number, h: number) => {
    const key = (y * W1 + x) * heightBase + h
    let id = vmap.get(key)
    if (id === undefined) {
      id = pos.n / 3
      vmap.set(key, id)
      pos.push3(x * pitch, (rows - y) * pitch, zs[h])
    }
    return id
  }
  const cell = (x: number, y: number) =>
    x < 0 || y < 0 || x >= cols || y >= rows ? 0 : H[y * cols + x]

  // heights present at a grid corner, restricted to [lo, hi], ascending
  const scratch: number[] = []
  const cornerHeights = (x: number, y: number, lo: number, hi: number) => {
    scratch.length = 0
    const hs = [cell(x - 1, y - 1), cell(x, y - 1), cell(x - 1, y), cell(x, y)]
    for (const h of hs) if (h >= lo && h <= hi && !scratch.includes(h)) scratch.push(h)
    return scratch.sort((a, b) => a - b).slice()
  }

  /** wall between corners P and Q from height lo to hi; its outward normal is to the right of P→Q (seen from above) */
  const wall = (px: number, py: number, qx: number, qy: number, lo: number, hi: number) => {
    const P = cornerHeights(px, py, lo, hi),
      Q = cornerHeights(qx, qy, lo, hi)
    let i = 0,
      j = 0
    while (i < P.length - 1 || j < Q.length - 1) {
      const advQ = i === P.length - 1 || (j < Q.length - 1 && Q[j + 1] <= P[i + 1])
      if (advQ) {
        tri.push3(vert(px, py, P[i]), vert(qx, qy, Q[j]), vert(qx, qy, Q[j + 1]))
        j++
      } else {
        tri.push3(vert(px, py, P[i]), vert(qx, qy, Q[j]), vert(px, py, P[i + 1]))
        i++
      }
    }
  }

  // run endpoints per row: x positions where the height changes, plus 0 and cols
  const E: Int32Array[] = []
  for (let y = 0; y < rows; y++) {
    const xs = [0],
      o = y * cols
    for (let x = 1; x < cols; x++) if (H[o + x] !== H[o + x - 1]) xs.push(x)
    xs.push(cols)
    E.push(Int32Array.from(xs))
  }
  const merge = (a: Int32Array, b: Int32Array) => {
    const out: number[] = []
    let i = 0,
      j = 0
    while (i < a.length || j < b.length) {
      const v = j >= b.length || (i < a.length && a[i] <= b[j]) ? a[i++] : b[j++]
      if (out[out.length - 1] !== v) out.push(v)
    }
    return Int32Array.from(out)
  }
  // S[y] = vertex x positions along grid line y
  const S: Int32Array[] = []
  for (let y = 0; y <= rows; y++)
    S.push(y === 0 ? E[0] : y === rows ? E[rows - 1] : merge(E[y - 1], E[y]))

  const slice = (s: Int32Array, x0: number, x1: number) => {
    let a = 0
    while (s[a] < x0) a++
    let b = a
    while (s[b] < x1) b++
    return s.subarray(a, b + 1)
  }

  // top faces
  for (let y = 0; y < rows; y++) {
    const e = E[y]
    for (let k = 0; k < e.length - 1; k++) {
      const x0 = e[k],
        x1 = e[k + 1],
        h = H[y * cols + x0]
      if (h === 0) continue // hole: no top face
      const A = slice(S[y], x0, x1) // upper edge (grid y)
      const B = slice(S[y + 1], x0, x1) // lower edge (grid y+1)
      let i = 0,
        j = 0
      while (i < B.length - 1 || j < A.length - 1) {
        const advB = j === A.length - 1 || (i < B.length - 1 && B[i + 1] <= A[j + 1])
        if (advB) {
          tri.push3(vert(B[i], y + 1, h), vert(B[i + 1], y + 1, h), vert(A[j], y, h))
          i++
        } else {
          tri.push3(vert(B[i], y + 1, h), vert(A[j + 1], y, h), vert(A[j], y, h))
          j++
        }
      }
    }
  }

  // horizontal walls (between row y-1 above and row y below), including the top and bottom borders
  for (let y = 0; y <= rows; y++) {
    const s = S[y]
    for (let k = 0; k < s.length - 1; k++) {
      const x0 = s[k],
        x1 = s[k + 1]
      const up = cell(x0, y - 1),
        dn = cell(x0, y)
      if (up > dn) wall(x0, y, x1, y, dn, up)
      else if (dn > up) wall(x1, y, x0, y, up, dn)
    }
  }

  // vertical walls (between column x-1 and x), including the left and right borders
  for (let y = 0; y < rows; y++) {
    const e = E[y]
    for (let k = 0; k < e.length; k++) {
      const x = e[k]
      const l = cell(x - 1, y),
        r = cell(x, y)
      if (l > r) wall(x, y + 1, x, y, r, l)
      else if (r > l) wall(x, y, x, y + 1, l, r)
    }
    // borders: E always contains 0 and cols, handled above because cell() is 0 outside
  }

  // bottom faces: a down-facing cap at z=0 over every occupied cell, mirroring the top-face loop
  // (reversed winding) over maximal runs of occupied cells so its edges align with the walls.
  for (let y = 0; y < rows; y++) {
    let x = 0
    while (x < cols) {
      if (H[y * cols + x] === 0) {
        x++
        continue
      }
      let x1 = x + 1
      while (x1 < cols && H[y * cols + x1] !== 0) x1++
      const A = slice(S[y], x, x1) // upper edge (grid y)
      const B = slice(S[y + 1], x, x1) // lower edge (grid y+1)
      let i = 0,
        j = 0
      while (i < B.length - 1 || j < A.length - 1) {
        const advB = j === A.length - 1 || (i < B.length - 1 && B[i + 1] <= A[j + 1])
        if (advB) {
          tri.push3(vert(A[j], y, 0), vert(B[i + 1], y + 1, 0), vert(B[i], y + 1, 0))
          i++
        } else {
          tri.push3(vert(A[j], y, 0), vert(A[j + 1], y, 0), vert(B[i], y + 1, 0))
          j++
        }
      }
      x = x1
    }
  }

  return { positions: pos.done(), triangles: tri.done() }
}

/**
 * Heightmap mesher (lithophane): turns a grid of per-POINT continuous thicknesses into one watertight,
 * consistently-oriented solid with a SMOOTH sloped top — unlike terraceMesh's flat terraces. Used only
 * for lithophanes, where thickness is a continuous function of brightness and the slicer does the layer
 * quantization (so the printed gradients read smoothly).
 *
 * The cols×rows samples are grid VERTICES (not cells); there are (cols-1)×(rows-1) cells. A cell is
 * emitted iff all four of its corner points are kept. Each emitted cell contributes:
 *  - a sloped top: 2 triangles sharing the uniform v00→v11 diagonal (so adjacent cells share the full
 *    grid-line edge — no T-junctions), wound CCW-from-above (outward +z), same y-flip as terraceMesh
 *  - a vertical skirt quad on each cell edge whose neighbouring cell is dropped/outside
 * The flat bottom is then ONE cap at z=0 over the footprint outline (the skirts' bottom edges, chained
 * into a loop and fanned from the loop's centroid), NOT a per-point grid — that halves the triangles and
 * stops the slicer from seeing a dense sheet of redundant downward faces (which its support advisor can
 * misread as "floating regions"). Each lithophane footprint is convex (a full rectangle, or cornerMask's
 * convex rounded rectangle, or insetRoundedMask's concentric inset of one — also convex), so the centroid
 * is strictly interior and never collinear with a boundary edge — every fan triangle is non-degenerate
 * (one extra interior vertex per loop).
 * One shared top vertex per grid point, plus one shared bottom vertex per OUTLINE point (lazy dedup
 * tables) and the centroid, is what keeps it watertight. Manifold: interior top edges cancel between
 * adjacent cells; each boundary top edge is matched by its skirt's top edge; skirt vertical edges pair
 * along the boundary; the cap's centre spokes pair between adjacent fan triangles; and every skirt bottom
 * edge is matched exactly once by the cap. A continuous top has no diagonal-only pinches, so fixPinches
 * is unnecessary. Thicknesses are > 0 everywhere, so there are no zero-height holes beyond the keep mask.
 *
 * @param Z per grid-point thickness in mm, row-major (row 0 = top of the image), length cols*rows
 * @param keep per grid-point keep flag (length cols*rows); null = full rectangle
 */
export function heightmapMesh(
  Z: Float32Array,
  cols: number,
  rows: number,
  pitch: number,
  keep?: Uint8Array | null,
): Mesh {
  if (cols < 2 || rows < 2) throw new Error('heightmap needs at least a 2×2 grid')
  const pos = new Grow((n) => new Float32Array(n), 1 << 20)
  const tri = new Grow((n) => new Uint32Array(n), 1 << 21)
  const topIdx = new Int32Array(cols * rows).fill(-1)
  const botIdx = new Int32Array(cols * rows).fill(-1)

  const top = (x: number, y: number) => {
    const i = y * cols + x
    if (topIdx[i] < 0) {
      topIdx[i] = pos.n / 3
      pos.push3(x * pitch, (rows - 1 - y) * pitch, Z[i])
    }
    return topIdx[i]
  }
  const bot = (x: number, y: number) => {
    const i = y * cols + x
    if (botIdx[i] < 0) {
      botIdx[i] = pos.n / 3
      pos.push3(x * pitch, (rows - 1 - y) * pitch, 0)
    }
    return botIdx[i]
  }
  // A cell is identified by its top-left point (cx, cy) and spans points (cx..cx+1, cy..cy+1).
  const cellOn = (cx: number, cy: number) => {
    if (cx < 0 || cy < 0 || cx >= cols - 1 || cy >= rows - 1) return false
    if (!keep) return true
    const o = cy * cols + cx
    return !!(keep[o] && keep[o + 1] && keep[o + cols] && keep[o + cols + 1])
  }
  // The bottom cap's outline, built as it goes: each skirt's bottom edge bB→bA must be matched by the
  // cap's reverse edge bA→bB, so record the directed grid-point edge A→B (keyed start→end). Chaining
  // these yields the footprint loop(s) to triangulate once the walls are done.
  const capNext = new Map<number, number>()
  // skirt quad from a top edge (A→B) down to z=0; outward normal is to the right of A→B seen from above.
  const skirt = (ax: number, ay: number, bx: number, by: number) => {
    const tA = top(ax, ay),
      tB = top(bx, by),
      bA = bot(ax, ay),
      bB = bot(bx, by)
    tri.push3(tA, tB, bB)
    tri.push3(tA, bB, bA)
    capNext.set(ay * cols + ax, by * cols + bx)
  }

  for (let cy = 0; cy < rows - 1; cy++) {
    for (let cx = 0; cx < cols - 1; cx++) {
      if (!cellOn(cx, cy)) continue
      // corners: v00 top-left, v10 top-right, v01 bottom-left, v11 bottom-right (grid indices)
      const t00 = top(cx, cy),
        t10 = top(cx + 1, cy),
        t01 = top(cx, cy + 1),
        t11 = top(cx + 1, cy + 1)
      // sloped top (CCW from above), uniform v00→v11 diagonal
      tri.push3(t00, t11, t10)
      tri.push3(t00, t01, t11)
      // skirt walls where the neighbour cell across an edge is absent (A→B = reverse of the surface edge)
      if (!cellOn(cx, cy - 1)) skirt(cx, cy, cx + 1, cy) // north: v00→v10
      if (!cellOn(cx, cy + 1)) skirt(cx + 1, cy + 1, cx, cy + 1) // south: v11→v01
      if (!cellOn(cx - 1, cy)) skirt(cx, cy + 1, cx, cy) // west: v01→v00
      if (!cellOn(cx + 1, cy)) skirt(cx + 1, cy, cx + 1, cy + 1) // east: v10→v11
    }
  }

  // Close the bottom: chain the skirt edges into outline loop(s) and cap each with a fan from its own
  // centroid. The footprint is convex, so the centroid is strictly interior and never collinear with a
  // boundary edge — every fan triangle is non-degenerate (a vertex-only triangulation would instead
  // strand each straight edge's collinear points). Emitting (centre, A, B) per boundary edge A→B keeps
  // those edges matching the skirts and winds every triangle −z (the one extra vertex per loop is nil).
  // LOAD-BEARING: the centroid fan is correct ONLY because the footprint is convex (a full rectangle, or
  // cornerMask's convex monotone-stepped rounded rectangle — the only producers today). A concave
  // footprint or one with interior holes would put the centroid outside the loop (or in a hole),
  // yielding a self-intersecting cap that checkManifold() would NOT flag (it only checks edge pairing +
  // signed volume). The convexity guard below enforces this precondition loudly; introducing a concave
  // keep mask means replacing this fan with a real polygon triangulation.
  const capped = new Set<number>()
  for (const start of capNext.keys()) {
    if (capped.has(start)) continue
    const loop: number[] = []
    for (let p: number | undefined = start; p !== undefined && !capped.has(p); p = capNext.get(p)) {
      capped.add(p)
      loop.push(p)
    }
    const m = loop.length
    if (m < 3) continue
    const gx = loop.map((pt) => pt % cols)
    const gy = loop.map((pt) => (pt / cols) | 0)
    // grid-space centroid and loop orientation (2× signed area)
    let cgx = 0,
      cgy = 0,
      area2 = 0
    for (let k = 0; k < m; k++) {
      cgx += gx[k]
      cgy += gy[k]
      const c = (k + 1) % m
      area2 += gx[k] * gy[c] - gx[c] * gy[k]
    }
    cgx /= m
    cgy /= m
    const orient = area2 >= 0 ? 1 : -1
    // Enforce the precondition the fan depends on: the centroid must lie strictly inside EVERY boundary
    // edge (i.e. the footprint is star-shaped from its centroid). A concave footprint fails this — its
    // centroid falls outside the kernel and the fan self-intersects, invalid geometry checkManifold
    // cannot see. cornerMask's rounded rectangle is star-shaped from its centre (a monotone staircase
    // has alternating ±turns but the centre still sees every edge), so it passes.
    for (let k = 0; k < m; k++) {
      const c = (k + 1) % m
      const side = (gx[c] - gx[k]) * (cgy - gy[k]) - (gy[c] - gy[k]) * (cgx - gx[k])
      if (side * orient <= 0)
        throw new Error(
          'heightmapMesh: concave footprint — the centroid-fan cap needs a convex (star-shaped) outline',
        )
    }
    const bx = loop.map((pt) => bot(pt % cols, (pt / cols) | 0))
    const centre = pos.n / 3
    pos.push3(cgx * pitch, (rows - 1 - cgy) * pitch, 0)
    for (let k = 0; k < m; k++) tri.push3(centre, bx[k], bx[(k + 1) % m])
  }

  return { positions: pos.done(), triangles: tri.done() }
}

/**
 * Which flat dimension stands up: 'landscape' keeps the image width on the bed (the longer edge when
 * width ≥ height); 'portrait' puts the image height on the bed. Either way the relief depth lies flat
 * (bed-X) and the shorter dimension rises in +Z — so the panel sits on its LONGER edge.
 */
export type StandOrientation = 'landscape' | 'portrait'

/**
 * Stand a flat panel (authored in the first octant: X=image width, Y=image height, Z=relief depth,
 * bottom at z=0) up on edge. Both mappings are PROPER rotations (det = +1), so winding — and the
 * signed volume, and the un-mirrored image — are preserved; `triangles` is copied verbatim.
 *
 *  - landscape: (x,y,z) → (z, x, y)      width → bed-Y, height → up-Z, depth → bed-X
 *  - portrait:  (x,y,z) → (z, y, W−x)    height → bed-Y, width → up-Z, depth → bed-X
 *
 * A bare axis swap (e.g. (z,y,x)) would be a reflection (det = −1) — closed and edge-paired, so
 * checkManifold's edge test cannot see it, but it prints the panel inside-out and mirrors the image.
 * The portrait map negates one axis (then re-grounds by +W) to stay a rotation. Result min corner is
 * at the origin on every axis.
 */
export function standUpMesh(m: Mesh, orientation: StandOrientation, widthMm: number): Mesh {
  const src = m.positions
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i],
      y = src[i + 1],
      z = src[i + 2]
    if (orientation === 'landscape') {
      out[i] = z
      out[i + 1] = x
      out[i + 2] = y
    } else {
      out[i] = z
      out[i + 1] = y
      out[i + 2] = widthMm - x
    }
  }
  return { positions: out, triangles: m.triangles.slice() }
}

/** Translate every vertex by (dx,dy,dz); triangles unchanged. */
export function translateMesh(m: Mesh, dx: number, dy: number, dz: number): Mesh {
  const src = m.positions
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i] + dx
    out[i + 1] = src[i + 1] + dy
    out[i + 2] = src[i + 2] + dz
  }
  return { positions: out, triangles: m.triangles.slice() }
}

/**
 * Concatenate meshes into one multi-shell mesh: positions appended, each mesh's triangle indices
 * shifted by the running vertex count. The shells stay disjoint closed solids (every edge still pairs
 * within its own shell), so the result is a single object a slicer treats as one printable unit — used
 * by the plain-geometry writer to honor grouping (e.g. a border-held floating litho surface). A
 * single-mesh input is returned as a plain copy.
 */
export function concatMeshes(meshes: Mesh[]): Mesh {
  const positions = new Float32Array(meshes.reduce((a, m) => a + m.positions.length, 0))
  const triangles = new Uint32Array(meshes.reduce((a, m) => a + m.triangles.length, 0))
  let po = 0,
    to = 0,
    vbase = 0
  for (const m of meshes) {
    positions.set(m.positions, po)
    for (let i = 0; i < m.triangles.length; i++) triangles[to + i] = m.triangles[i] + vbase
    po += m.positions.length
    to += m.triangles.length
    vbase += m.positions.length / 3
  }
  return { positions, triangles }
}

/** Check that every directed edge appears once and its reverse once (closed, oriented 2-manifold). */
export function checkManifold(m: Mesh): { ok: boolean; bad: number; volume: number } {
  const t = m.triangles,
    p = m.positions
  const edges = new Map<string, number>()
  let vol = 0
  for (let i = 0; i < t.length; i += 3) {
    const v = [t[i], t[i + 1], t[i + 2]]
    for (let k = 0; k < 3; k++) {
      const key = `${v[k]},${v[(k + 1) % 3]}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
    const [a, b, c] = v.map((j) => [p[3 * j], p[3 * j + 1], p[3 * j + 2]])
    vol +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) -
        a[1] * (b[0] * c[2] - b[2] * c[0]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6
  }
  let bad = 0
  for (const [k, n] of edges) {
    const [a, b] = k.split(',')
    if (n !== 1 || edges.get(`${b},${a}`) !== 1) bad++
  }
  return { ok: bad === 0, bad, volume: vol }
}
