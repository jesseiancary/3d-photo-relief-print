// AUTO-DERIVED (do not hand-edit) from the Bambu "Lithophane Maker" sample scaffolds (scaffold.3mf):
// the exact `scaffolding_lb_reori` / `scaffolding_rb_reori` meshes, in their native local frame —
//   x ∈ [-20.2, 20.2]  (x = +20.2 is the face that welds to the lithophane back; the foot reaches -20.2 behind)
//   y ∈ [-22.5, 22.5]  (LB's contact edge is at y = -22.5, RB's at y = +22.5)
//   z ∈ [-54, 54]      (full height; the strut connects a fixed foot at z<0 to a top cap at z>0 with no
//                        mid-height vertices, so the height is changed by moving only the top cap)
// buildVerticalAssembly() places these: welded to the two back corner edges (by lithophane width) and
// scaled to the lithophane height. See SCAFFOLD_DEPTH_MM / SCAFFOLD_HALF_MM for the placement math.
import type { Mesh } from './mesh'

/** x-span (mm): how far the scaffold reaches behind the lithophane back face. */
export const SCAFFOLD_DEPTH_MM = 40.4
/** native half-extents the placement math references: contact face at +X_HALF, contact edge at ±Y_HALF, native z half-height. */
export const SCAFFOLD_X_HALF = 20.2
export const SCAFFOLD_Y_HALF = 22.5
export const SCAFFOLD_Z_HALF = 54
/**
 * Minimum standing height (mm) the height remap is valid at. The strut joins a fixed foot (native z<0,
 * top ≈ 8.7 mm above the bed) to a fixed top cap (native z ∈ [46,54], i.e. the top 8 mm); below their
 * combined height the cap would fold into the foot (a self-intersecting solid checkManifold can't see).
 * Only a sub-~20 mm panel hits this, which is degenerate to print vertically anyway.
 */
export const SCAFFOLD_MIN_HEIGHT_MM = 20

export const SCAFFOLD_LB: Mesh = {
  positions: new Float32Array([
    13.8, -21.7, 54, 4.9, -21.7, -45.3397, 7.26929, -21.7, 54, 19.8, -21.7, -45.3397, 19.8, -21.7,
    -54, 18.8, -16.9309, -53.6, 14.6, -19.7, -48.8038, -20.2, -22.5, -54, -8.27999, -22.5, -53.6,
    -20.2, -22.5, -53.6, 13.8, -19.7, -48.8038, 13.8, -21.7, -45.3397, 13.8, -19.7, 46, 14.6, -21.7,
    -45.3397, 14.6, -19.7, 46, 20.2, -22.5, 54, 20.2, -22.5, -54, 20.2, -21.7, -54, 20.2, -21.7, 54,
    18.8, 22.5, -53.6, 9.66906, -16.9309, -53.6, 18.8, -16.9309, -54, 18.8, 22.5, -54, -8.27999,
    -22.5, -46, 7.26929, -22.5, 54, 14.6, -21.7, 54, 13.8, -20.02, 54, 14.6, -20.02, 54, -20.2,
    22.5, -54, -20.2, 22.5, -53.6, -8.27999, -21.7, -53.6, -8.27999, -21.7, -46, 4.9, -21.7, -53.6,
  ]),
  triangles: new Uint32Array([
    0, 1, 2, 3, 4, 5, 5, 6, 3, 7, 8, 9, 10, 11, 12, 6, 10, 12, 13, 6, 14, 1, 0, 11, 15, 16, 17, 18,
    17, 3, 18, 3, 13, 19, 20, 5, 5, 21, 22, 23, 24, 2, 5, 4, 21, 11, 0, 12, 14, 6, 12, 25, 13, 14,
    16, 15, 24, 13, 25, 18, 17, 18, 15, 26, 12, 0, 27, 14, 12, 12, 26, 27, 14, 27, 25, 21, 28, 22,
    22, 28, 19, 19, 5, 22, 29, 9, 19, 8, 30, 9, 7, 9, 29, 30, 8, 23, 23, 31, 30, 9, 30, 20, 31, 32,
    30, 8, 7, 16, 8, 24, 23, 2, 31, 23, 16, 7, 28, 28, 7, 29, 17, 4, 3, 28, 29, 19, 16, 4, 17, 20,
    30, 32, 20, 32, 1, 20, 1, 11, 31, 2, 1, 24, 8, 16, 19, 9, 20, 13, 3, 6, 16, 28, 4, 32, 31, 1,
    20, 6, 5, 4, 28, 21, 20, 11, 10, 20, 10, 6, 25, 24, 15, 18, 25, 15, 27, 26, 0, 25, 27, 0, 25, 0,
    24, 0, 2, 24,
  ]),
}

export const SCAFFOLD_RB: Mesh = {
  positions: new Float32Array([
    19.8, 21.7, -45.3397, 14.6, 21.7, 54, 14.6, 21.7, -45.3397, 13.8, 19.7, -48.8038, 9.66905,
    16.9309, -53.6, 14.6, 19.7, -48.8038, 18.8, 16.9309, -53.6, 18.8, 16.9309, -54, 19.8, 21.7, -54,
    20.2, 21.7, -54, 20.2, 22.5, -54, -8.28, 22.5, -53.6, 20.2, 22.5, 54, 13.8, 21.7, -45.3397,
    13.8, 19.7, 46, 14.6, 19.7, 46, 16.168, 21.7, 54, 20.2, 21.7, 54, -20.2, -22.5, -53.6, -20.2,
    -22.5, -54, 18.8, -22.5, -53.6, 7.26929, 22.5, 54, -8.28, 21.7, -46, 7.26929, 21.7, 54, -8.28,
    22.5, -46, 13.8, 21.7, 54, 13.8, 20.02, 54, 14.6, 20.02, 54, 18.8, -22.5, -54, -20.2, 22.5, -54,
    -20.2, 22.5, -53.6, -8.28, 21.7, -53.6, 4.89999, 21.7, -53.6, 4.89999, 21.7, -45.3397,
  ]),
  triangles: new Uint32Array([
    0, 1, 2, 3, 4, 5, 5, 4, 6, 5, 0, 2, 0, 5, 6, 6, 7, 8, 0, 6, 8, 0, 8, 9, 9, 8, 10, 11, 12, 10,
    13, 3, 14, 3, 5, 14, 5, 2, 15, 9, 16, 0, 10, 17, 9, 18, 19, 20, 21, 22, 23, 12, 24, 21, 13, 25,
    23, 25, 13, 14, 14, 5, 15, 2, 1, 15, 1, 0, 16, 16, 9, 17, 17, 10, 12, 14, 26, 25, 15, 26, 14,
    26, 15, 27, 27, 15, 1, 6, 28, 7, 18, 29, 19, 18, 20, 30, 29, 18, 30, 29, 30, 11, 11, 30, 31, 19,
    29, 10, 11, 31, 24, 24, 31, 22, 31, 30, 4, 22, 31, 32, 10, 29, 11, 22, 21, 24, 20, 19, 28, 4,
    13, 33, 13, 4, 3, 4, 20, 6, 23, 33, 13, 23, 22, 33, 28, 19, 7, 12, 11, 24, 33, 32, 4, 32, 31, 4,
    22, 32, 33, 8, 19, 10, 7, 19, 8, 4, 30, 20, 20, 28, 6, 17, 12, 16, 16, 12, 1, 12, 25, 1, 25, 26,
    1, 26, 27, 1, 12, 23, 25, 12, 21, 23,
  ]),
}
