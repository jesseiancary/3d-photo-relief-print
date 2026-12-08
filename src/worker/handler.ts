/** Runs in the Web Worker (or on the main thread as a fallback when workers are unavailable). */
import { applyCornerAlpha, gridFor, histogram, rgbaToGray, type Gray } from '../core/image'
import { cornerMask, type Mesh } from '../core/mesh'
import {
  borderRingCells,
  buildBorderMesh,
  buildLithophaneMesh,
  buildMesh,
  buildVerticalAssembly,
  exportFilaments,
  grayRGBA,
  insetRoundedMask,
  lithophanePitch,
  process,
  simulatedRGBA,
  stepWedge,
} from '../core/pipeline'
import { write3mf } from '../core/threemf'
import type { CropSettings } from '../core/types'
import type { Request, Response } from './protocol'

export const PREVIEW_ROWS = 900

type Post = (msg: Response, transfer?: Transferable[]) => void

/** A source-pixel rectangle to sample from the bitmap. */
export interface SrcRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** Rasterize a region of the loaded bitmap to a cols×rows grey buffer. */
export type ToGray = (bitmap: ImageBitmap, cols: number, rows: number, rect?: SrcRect) => Gray

export interface HandlerDeps {
  /** How to rasterize the bitmap; defaults to an OffscreenCanvas path (overridable in tests). */
  toGray?: ToGray
}

/** The production rasterizer: draw over white onto an OffscreenCanvas, then read it back. */
const canvasToGray: ToGray = (source, cols, rows, rect) => {
  const c = new OffscreenCanvas(cols, rows)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, cols, rows)
  const r = rect ?? { sx: 0, sy: 0, sw: source.width, sh: source.height }
  ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, cols, rows)
  return rgbaToGray(ctx.getImageData(0, 0, cols, rows).data, cols, rows)
}

/**
 * Resolve a normalized crop to an integer source-pixel rectangle within the bitmap. Origin and far
 * edge are rounded from the same fractions and both clamped to the bitmap, so a rounded `sx+sw`
 * can't overshoot the width by a pixel (which would sample the white fill and leave a base-tone
 * sliver on the right/bottom edge).
 */
const cropRect = (source: ImageBitmap, crop: CropSettings): SrcRect => {
  const axis = (origin: number, extent: number, size: number) => {
    const lo = Math.min(size - 1, Math.max(0, Math.round(origin * size)))
    const hi = Math.min(size, Math.round((origin + extent) * size))
    return { lo, len: Math.max(1, hi - lo) }
  }
  const x = axis(crop.x, crop.w, source.width)
  const y = axis(crop.y, crop.h, source.height)
  return { sx: x.lo, sy: y.lo, sw: x.len, sh: y.len }
}

export function createHandler(post: Post, deps: HandlerDeps = {}) {
  const toGray = deps.toGray ?? canvasToGray
  let source: ImageBitmap | null = null
  const cache = new Map<string, Gray>()

  const grayAt = (cols: number, rows: number, rect: SrcRect): Gray => {
    const key = `${cols}x${rows}@${rect.sx},${rect.sy},${rect.sw},${rect.sh}`
    let g = cache.get(key)
    if (!g) {
      if (!source) throw new Error('No image loaded')
      g = toGray(source, cols, rows, rect)
      if (cache.size > 3) cache.clear()
      cache.set(key, g)
    }
    return g
  }

  return (req: Request) => {
    const reqId = 'reqId' in req ? req.reqId : -1
    try {
      if (req.kind === 'load') {
        source?.close()
        source = req.bitmap
        cache.clear()
        post({ kind: 'loaded', w: source.width, h: source.height })
        return
      }
      const s = req.settings
      const heightMm = s.print.heightIn * 25.4
      const litho = s.mode === 'lithophane'
      // Lithophanes mesh at a nozzle-derived pitch (far coarser than the relief Model-Detail grid); the
      // preview and export both build at this pitch so the preview matches the exported model. A vertical
      // print refines it to the layer height so the standing (Z) image axis isn't under-sampled below
      // what the layers can print (see lithophanePitch).
      const pitch = litho ? lithophanePitch(s.print, s.lithophane.vertical) : s.print.pitchMm

      if (req.kind === 'preview') {
        if (!source) return
        const rect = cropRect(source, s.crop)
        const full = gridFor(rect.sw, rect.sh, heightMm, pitch, Infinity, litho)
        // Sample the DISPLAYED bitmap finely regardless of the export mesh pitch. A flat litho meshes
        // at the lean half-nozzle pitch (in-plane detail is nozzle-bound), which under-samples the
        // on-screen image vs. vertical's layer-height pitch — smaller, fuzzier for no real reason. The
        // preview is just backlit grey, so sample it at the vertical (fine) pitch for BOTH orientations:
        // flat and vertical now preview at the same density. This intentionally shows slightly finer XY
        // detail than the flat mesh carries — closer to the print's truth; don't "fix" it back. `full`
        // (above) stays on the export pitch so the border decision and posted size still match the export.
        // Only the flat litho pitch actually changes here (vertical `pitch` is already the fine pitch, and
        // relief previewPitch === pitch === s.print.pitchMm); the cost is that a flat litho preview now
        // runs process()'s slope-limiter on the finer grid — the same per-preview cost vertical already pays.
        const previewPitch = litho ? lithophanePitch(s.print, true) : pitch
        const g = gridFor(rect.sw, rect.sh, heightMm, previewPitch, PREVIEW_ROWS, litho)
        const src = grayAt(g.cols, g.rows, rect)
        const p = process(src, s, g.mmPerPx)
        const hist = histogram(src)
        const adj = grayRGBA(p.adjusted)
        // Lithophane prints a smooth heightmap, so its backlit look is just the (continuous) adjusted
        // grey — reuse `adj` (a clone, since applyCornerAlpha mutates it) instead of re-rasterizing or
        // rendering the discrete tone palette, so the preview matches the print.
        const sim = litho ? adj.slice() : simulatedRGBA(p.tones, p.plan)
        // Decide the border on the FULL-res grid (same call the export makes, since `full` uses the
        // export pitch), so the preview shows/hides the frame exactly as the exported model does near
        // the minimum-size threshold — not on the coarser PREVIEW_ROWS grid.
        const border = litho && borderRingCells(full.cols, full.rows, full.mmPerPx, s) > 0
        // A bordered litho's outer silhouette is the frame's outer edge, which rounds on the
        // (cols-1)×(rows-1) cell footprint; match that basis so the previewed corner matches the export.
        const radiusBasis = border ? Math.max(g.cols - 1, g.rows - 1) : Math.max(g.cols, g.rows)
        const keep = cornerMask(g.cols, g.rows, (s.print.cornerRadius / 100) * radiusBasis)
        applyCornerAlpha(sim, keep)
        // With a border on, the outer ring prints as a solid maxMm frame (backlit → darkest) and the
        // litho surface is clipped out of it. Paint that band black so the preview matches the export.
        // The ring WIDTH is in preview cells (the physical border-width mm); guard the coarse grid holding it.
        const ring = border ? Math.max(1, Math.round(s.lithophane.border / g.mmPerPx)) : 0
        if (ring > 0 && g.cols - 1 >= 2 * ring + 1 && g.rows - 1 >= 2 * ring + 1) {
          // The frame is the footprint minus the inset rounded region the litho fills (same shape and
          // corner-radius basis as the exported frame). Paint it black (maxMm → darkest backlit); leave
          // the rounded-off corners and the litho interior untouched.
          const hole = insetRoundedMask(
            g.cols,
            g.rows,
            (s.print.cornerRadius / 100) * Math.max(g.cols - 1, g.rows - 1),
            ring,
          )
          for (let i = 0; i < g.cols * g.rows; i++) {
            if (hole[i] || (keep && !keep[i])) continue
            const j = i * 4
            sim[j] = sim[j + 1] = sim[j + 2] = 0
            sim[j + 3] = 255
          }
        }
        // gridFor already returns the true footprint for each mesh type (vertex-spanned for lithophane,
        // cell-spanned for relief), so the preview size matches the exported model in both modes.
        post(
          {
            kind: 'preview',
            reqId,
            cols: g.cols,
            rows: g.rows,
            widthMm: full.widthMm,
            heightMm: full.heightMm,
            sim,
            adj,
            plan: p.plan,
            counts: p.counts,
            hist,
          },
          [sim.buffer, adj.buffer],
        )
        return
      }

      if (req.kind === 'export') {
        if (!source) throw new Error('Upload a photo first')
        const rect = cropRect(source, s.crop)
        const g = gridFor(rect.sw, rect.sh, heightMm, pitch, Infinity, litho)
        post({ kind: 'progress', reqId, stage: 'Processing image', frac: 0.05 })
        const p = process(grayAt(g.cols, g.rows, rect), s, g.mmPerPx)
        post({ kind: 'progress', reqId, stage: 'Building mesh', frac: 0.25 })
        // Lithophane: smooth heightmap mesh (continuous top), built at g.mmPerPx — which gridFor has
        // vertex-spanned (heightMm/(rows-1)) so the cols×rows samples span the full requested footprint.
        // Three mesh shapes:
        //  - vertical lithophane: stood-up panel + optional border + two back braces. With a border the
        //    litho surface is clipped/centered (floats at ≈ the border width), so the litho + border are
        //    GROUPED into one slicer object (parts sharing a build item) — the object reaches the bed via
        //    the border and the slicer can't auto-drop the floating surface. Scaffolds stay separate;
        //  - flat lithophane: smooth heightmap panel + optional border frame, grouped the same way;
        //  - relief: the terraced builder with [widthMm, heightMm] unchanged.
        // Grouped objects and their parts are named off the project title ("Title (assembly)" →
        // "Title (lithophane)", "Title (border)"); the title itself still drives the file/Title metadata.
        let mesh: Mesh
        let pinches: number
        let extras: { mesh: Mesh; name: string }[]
        let sizeMm: [number, number]
        let groups: number[][] | undefined
        let mainName: string | undefined
        let groupNames: string[] | undefined
        if (litho && s.lithophane.vertical) {
          const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
          mesh = a.panel
          pinches = 0
          extras = [
            ...(a.border ? [{ mesh: a.border, name: `${req.title} (border)` }] : []),
            { mesh: a.scaffolds[0], name: `${req.title} (left scaffold)` },
            { mesh: a.scaffolds[1], name: `${req.title} (right scaffold)` },
          ]
          sizeMm = a.sizeMm
          // Group the litho (0) + border (1) into one assembled object; scaffolds (2,3) each their own.
          // (No border → the litho sits on the bed and won't float, so the default layout is fine.)
          groups = a.border ? [[0, 1], [2], [3]] : undefined
          mainName = a.border ? `${req.title} (lithophane)` : undefined
          groupNames = a.border ? [`${req.title} (assembly)`] : undefined
        } else if (litho) {
          const r = buildLithophaneMesh(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
          mesh = r.mesh
          pinches = r.pinches
          const border = buildBorderMesh(g.cols, g.rows, s, g.mmPerPx)
          extras = border ? [{ mesh: border, name: `${req.title} (border)` }] : []
          groups = border ? [[0, 1]] : undefined
          mainName = border ? `${req.title} (lithophane)` : undefined
          groupNames = border ? [`${req.title} (assembly)`] : undefined
          sizeMm = [g.widthMm, g.heightMm]
        } else {
          const r = buildMesh(p.tones, g.cols, g.rows, p.plan, g.mmPerPx, s.print.cornerRadius)
          mesh = r.mesh
          pinches = r.pinches
          extras = []
          groups = undefined
          mainName = undefined
          groupNames = undefined
          sizeMm = [g.widthMm, g.heightMm]
        }
        const bytes = write3mf(
          {
            mesh,
            title: req.title,
            plan: p.plan,
            filaments: exportFilaments(s),
            print: s.print,
            template: req.template,
            sizeMm,
            bedMm: req.bedMm,
            extras,
            groups,
            mainName,
            groupNames,
          },
          (f) => post({ kind: 'progress', reqId, stage: 'Writing 3MF', frac: 0.4 + 0.6 * f }),
        )
        post(
          {
            kind: 'exported',
            reqId,
            bytes,
            triangles:
              (mesh.triangles.length + extras.reduce((n, e) => n + e.mesh.triangles.length, 0)) / 3,
            pinches,
            sizeMm,
            plan: p.plan,
          },
          [bytes.buffer],
        )
        return
      }

      if (req.kind === 'wedge') {
        const w = stepWedge(s)
        const bytes = write3mf({
          mesh: w.mesh,
          title: req.title,
          plan: w.plan,
          filaments: s.filaments,
          print: s.print,
          template: req.template,
          sizeMm: w.sizeMm,
          bedMm: req.bedMm,
        })
        post(
          {
            kind: 'exported',
            reqId,
            bytes,
            triangles: w.mesh.triangles.length / 3,
            pinches: 0,
            sizeMm: w.sizeMm,
            plan: w.plan,
          },
          [bytes.buffer],
        )
      }
    } catch (e) {
      post({ kind: 'error', reqId, message: e instanceof Error ? e.message : String(e) })
    }
  }
}
