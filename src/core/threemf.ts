/**
 * 3MF writer with two modes:
 *  - Bambu project (a template is given): the mesh as a referenced object plus the slicer's own
 *    project_settings.config (recolored to the stack), model_settings.config, slice_info.config and
 *    custom_gcode_per_layer.xml (the swaps). The model's Application tag is copied from the template —
 *    Bambu Studio drops ALL config, swaps included, unless that tag reads "BambuStudio-<version>".
 *  - Plain geometry (no template): a bare core-spec 3MF for other slicers, with swap-instructions.txt.
 */
import { strToU8, Zip, ZipDeflate } from 'fflate'

import { DEFAULT_BED_MM } from './defaults'
import { concatMeshes, type Mesh } from './mesh'
import { projectConfigFor, type SlicerTemplate } from './template'
import type { TonePlan } from './tones'
import type { Filament, PrintSettings } from './types'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const num = (v: number) => {
  const s = v.toFixed(4)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

export function swapInstructions(
  title: string,
  plan: TonePlan,
  filaments: Filament[],
  p: PrintSettings,
  sizeMm: [number, number],
): string {
  const lines = [
    `${title}`,
    `Size: ${sizeMm[0].toFixed(1)} x ${sizeMm[1].toFixed(1)} mm, max height ${plan.maxZ.toFixed(2)} mm`,
    '',
    'Slicer settings',
    `  Layer height:        ${p.layerMm} mm`,
    `  First layer height:  ${p.firstLayerMm} mm`,
    '  Infill:              100%',
    '  Walls:               1',
    '  Ironing:             off',
    '',
    'Filaments (bottom to top)',
    ...filaments.map((f, i) => `  ${i + 1}. ${f.name}  ${f.color}  TD ${f.td}`),
    '',
    'Swaps',
    `  Start with ${filaments[0].name}`,
    ...plan.swaps.map(
      (s) => `  At layer ${s.layer} (${s.z.toFixed(2)} mm) swap to ${filaments[s.filament].name}`,
    ),
    '',
    'Printed tones (height -> expected look)',
    ...plan.tones.map((t) => `  ${t.z.toFixed(2)} mm  L*=${t.L.toFixed(0)}`),
    '',
  ]
  return lines.join('\n')
}

function bambuSwaps(plan: TonePlan, filaments: Filament[]): string {
  const rows = plan.swaps.map(
    (s) =>
      `<layer top_z="${s.z.toFixed(4)}" type="2" extruder="${s.filament + 1}" color="${esc(filaments[s.filament].color.toUpperCase())}" extra="" gcode="tool_change"/>`,
  )
  return `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${rows.join('\n')}\n<mode value="MultiAsSingle"/>\n</plate>\n</custom_gcodes_per_layer>\n`
}

const MODEL_NS =
  'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ' +
  'xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" ' +
  'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"'

// Production-extension UUID from a small integer. The ids are sequential and scheme-chosen so a
// single-object export reproduces Bambu's original 0001…0005 bytes exactly (see wrapperModel).
const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

// The identity 3×4 affine, as Bambu serializes it (row-major 3×4, translation last).
const IDENTITY = '1 0 0 0 1 0 0 0 1 0 0 0'

// --- shared mesh chunking (millions of triangles never become one giant string) ---
function* verticesAndTriangles(mesh: Mesh, openTag: string, closeTag: string): Generator<string> {
  yield openTag
  const p = mesh.positions,
    t = mesh.triangles
  const CH = 20000
  for (let i = 0; i < p.length; i += 3 * CH) {
    let s = ''
    for (let j = i; j < Math.min(p.length, i + 3 * CH); j += 3)
      s += `<vertex x="${num(p[j])}" y="${num(p[j + 1])}" z="${num(p[j + 2])}"/>\n`
    yield s
  }
  yield '    </vertices>\n    <triangles>\n'
  for (let i = 0; i < t.length; i += 3 * CH) {
    let s = ''
    for (let j = i; j < Math.min(t.length, i + 3 * CH); j += 3)
      s += `<triangle v1="${t[j]}" v2="${t[j + 1]}" v3="${t[j + 2]}"/>\n`
    yield s
  }
  yield closeTag
}

// --- multi-object writers ---------------------------------------------------------------------
// Meshes (main + extras) are written as N geometry objects (object_1.model), then grouped into G slicer
// objects via `groups` (default: G=N, each mesh alone). ID scheme (N meshes, G groups, g = 0..G-1):
//   geometry objects      id 1..N,   p:UUID 1..N        (scoped to object_1.model)
//   wrapper objects       id N+1+g,  one per group (its meshes become components)
//   p:UUIDs               allocated sequentially from N+1: per group the object then one per component,
//                         then the build element, then one per build item
// Every p:UUID must be unique within the package (Production Extension). For the default one-mesh-per-
// group case this reproduces Bambu's original 0001…0005 bytes for N=1, so a plain single-object export
// stays byte-identical. A group of >1 mesh = one object with those meshes as parts (one build item).

/** object_1.model: all meshes as separate Bambu-namespaced objects, referenced by the wrapper. */
function* objectsModel(meshes: Mesh[]): Generator<string> {
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${MODEL_NS}>\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <resources>\n`
  for (let i = 0; i < meshes.length; i++) {
    yield* verticesAndTriangles(
      meshes[i],
      `  <object id="${i + 1}" p:UUID="${uuid(i + 1)}" type="model">\n   <mesh>\n    <vertices>\n`,
      '    </triangles>\n   </mesh>\n  </object>\n',
    )
  }
  yield ' </resources>\n</model>\n'
}

/**
 * plain core-spec 3dmodel.model: one object + build item per GROUP, no slicer metadata. A multi-mesh
 * group is merged into a single multi-shell object (concatMeshes) so a grouped unit stays one object
 * reaching the bed — the plain analog of the template path's component parts. Generic slicers don't all
 * honor the production-extension components/assembly, so merging is the portable way to keep a grouped
 * (e.g. border-held, floating) surface fused to its frame. Default one-mesh-per-group ⇒ unchanged bytes.
 */
function* plainChunks(
  meshes: Mesh[],
  names: string[],
  title: string,
  groups: number[][],
): Generator<string> {
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <metadata name="Title">${esc(title)}</metadata>\n <metadata name="Application">Photo Relief</metadata>\n <resources>\n`
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g]
    const mesh = group.length === 1 ? meshes[group[0]] : concatMeshes(group.map((i) => meshes[i]))
    yield* verticesAndTriangles(
      mesh,
      `  <object id="${g + 1}" name="${esc(names[group[0]])}" type="model">\n   <mesh>\n    <vertices>\n`,
      '    </triangles>\n   </mesh>\n  </object>\n',
    )
  }
  const items = groups.map((_, g) => `  <item objectid="${g + 1}"/>`).join('\n')
  yield ` </resources>\n <build>\n${items}\n </build>\n</model>\n`
}

// The wrapper (3dmodel.model): one object per group, per the ID/UUID scheme documented at the top of
// this section. The `u` counter is the single source of the allocation order (object → components →
// build → items); keep that order to preserve the byte-identical default case.
function wrapperModel(
  n: number,
  groups: number[][],
  title: string,
  application: string,
  transform: string,
): string {
  let u = n + 1 // UUID counter (geometry objects consumed 1..n)
  const objects = groups
    .map((group, g) => {
      const objUuid = u++
      // Bambu writes the placement transform on the COMPONENTS of a multi-part (assembled) object and
      // leaves its build item identity; a single-part object carries the placement on its build item
      // instead (reproducing Bambu's original one-object bytes). The net plate position — component ∘
      // item — is identical either way.
      const compTx = group.length > 1 ? transform : IDENTITY
      const comps = group
        .map((meshIdx) => {
          const cUuid = u++
          return `    <component p:path="/3D/Objects/object_1.model" objectid="${meshIdx + 1}" p:UUID="${uuid(cUuid)}" transform="${compTx}"/>`
        })
        .join('\n')
      return `  <object id="${n + 1 + g}" p:UUID="${uuid(objUuid)}" type="model">
   <components>
${comps}
   </components>
  </object>`
    })
    .join('\n')
  const buildUuid = u++
  const items = groups
    .map(
      (group, g) =>
        `  <item objectid="${n + 1 + g}" p:UUID="${uuid(u++)}" transform="${group.length > 1 ? IDENTITY : transform}" printable="1"/>`,
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${MODEL_NS}>
 <metadata name="Application">${esc(application)}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${esc(title)}</metadata>
 <resources>
${objects}
 </resources>
 <build p:UUID="${uuid(buildUuid)}">
${items}
 </build>
</model>
`
}

function modelSettings(
  names: string[],
  groups: number[][],
  groupNames: string[] | undefined,
  transform: string,
): string {
  const n = names.length
  const objects = groups
    .map((group, g) => {
      const parts = group
        .map(
          (meshIdx, pi) => `    <part id="${pi + 1}" subtype="normal_part">
      <metadata key="name" value="${esc(names[meshIdx])}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <metadata key="extruder" value="1"/>
    </part>`,
        )
        .join('\n')
      return `  <object id="${n + 1 + g}">
    <metadata key="name" value="${esc(groupNames?.[g] ?? names[group[0]])}"/>
    <metadata key="extruder" value="1"/>
${parts}
  </object>`
    })
    .join('\n')
  const instances = groups
    .map(
      (_, g) => `    <model_instance>
      <metadata key="object_id" value="${n + 1 + g}"/>
      <metadata key="instance_id" value="${g}"/>
      <metadata key="identify_id" value="${100 + g}"/>
    </model_instance>`,
    )
    .join('\n')
  const assemble = groups
    .map((group, g) => {
      const id = n + 1 + g
      // Single-part object: the placement rides the object-level item (Bambu's one-object layout).
      if (group.length < 2)
        return `   <assemble_item object_id="${id}" instance_id="${g}" transform="${transform}" offset="0 0 0" />`
      // Multi-part (assembled) object: Bambu writes an identity transform on the object-level item and the
      // placement on each per-volume item instead. `volume_id` is a 0-based ORDINAL into the object's parts
      // (volume 0 = the first <part>), NOT the 1-based `<part id>` — the two numberings differing is Bambu's
      // own convention, confirmed in a real multi-part "Save Project" export (parts id="1"/"2" alongside
      // volume_id="0"/"1"). Net assembly-view position is the same as the one-part form.
      const instance = `   <assemble_item object_id="${id}" instance_id="${g}" transform="${IDENTITY}" offset="0 0 0" />`
      const vols = group
        .map(
          (_, vi) =>
            `   <assemble_item object_id="${id}" volume_id="${vi}" transform="${transform}" />`,
        )
        .join('\n')
      return `${instance}\n${vols}`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<config>
${objects}
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
${instances}
  </plate>
  <assemble>
${assemble}
  </assemble>
</config>
`
}

function sliceInfo(filaments: Filament[]): string {
  const rows = filaments
    .map(
      (f, i) =>
        `    <filament id="${i + 1}" tray_info_idx="GFA00" type="PLA" color="${esc(f.color.toUpperCase())}" used_m="0" used_g="0" />`,
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value=""/>
  </header>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="nozzle_diameters" value="0.4"/>
${rows}
  </plate>
</config>
`
}

// Bambu's own files don't declare the .config parts; declaring the JSON project_settings.config as
// application/xml makes the loader XML-parse JSON, which fails and drops all config.
const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="txt" ContentType="text/plain"/>
</Types>
`
const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`
const MODEL_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`

export interface ThreeMfInput {
  mesh: Mesh
  title: string
  plan: TonePlan
  filaments: Filament[]
  print: PrintSettings
  sizeMm: [number, number]
  /** square bed size (mm) the model is centered on; defaults to DEFAULT_BED_MM when omitted */
  bedMm?: number
  /** when set, write a slicer project reusing this template; otherwise write plain geometry */
  template?: SlicerTemplate | null
  /**
   * extra named objects written alongside the main mesh (e.g. the lithophane frame). Each is authored in
   * the main mesh's world coordinates, so they all share the one centering transform and stay registered.
   * Omitted/empty ⇒ a single object (byte-identical to before).
   */
  extras?: { mesh: Mesh; name: string }[]
  /**
   * How to group the objects (main + extras, indexed 0..N-1) into slicer OBJECTS. Each inner array is one
   * object; a group of >1 index becomes a single object with those meshes as PARTS (components sharing one
   * build item) — the slicer treats them as a unit (e.g. a lithophane and its frame assembled together).
   * Omitted ⇒ every mesh is its own object (byte-identical to before). The template path writes a group
   * as component parts; the plain path merges a group into one multi-shell object (no components). Must
   * reference each mesh index exactly once (validated in write3mf).
   */
  groups?: number[][]
  /** object/part name for the main mesh; defaults to `title`. (The file Title metadata always uses `title`.) */
  mainName?: string
  /** object-level name per group (model_settings), e.g. "assembly_1"; defaults to the first part's name. */
  groupNames?: string[]
}

function collect(build: (zip: Zip) => void): Uint8Array {
  const parts: Uint8Array[] = []
  let err: Error | null = null
  const zip = new Zip((e, chunk) => {
    if (e) err = e
    else parts.push(chunk)
  })
  build(zip)
  zip.end()
  if (err) throw err
  const n = parts.reduce((a, b) => a + b.length, 0)
  const out = new Uint8Array(n)
  let o = 0
  for (const b of parts) {
    out.set(b, o)
    o += b.length
  }
  return out
}

export function write3mf(inp: ThreeMfInput, onProgress?: (f: number) => void): Uint8Array {
  const enc = new TextEncoder()
  // Extra objects (e.g. the frame) share the main mesh's material and centering transform; they're
  // authored in the same world coordinates, so one transform keeps every object registered.
  const meshes = [inp.mesh, ...(inp.extras?.map((e) => e.mesh) ?? [])]
  const names = [inp.mainName ?? inp.title, ...(inp.extras?.map((e) => e.name) ?? [])]
  // How objects group into slicer objects (see ThreeMfInput.groups); default = each mesh on its own.
  // Both the template and plain paths honor it, so it's resolved here. Guard that it covers every mesh
  // exactly once — an omitted index orphans a geometry object; a repeated one double-references it —
  // since a malformed grouping would otherwise write without error and surface as a wrong plate.
  const groups = inp.groups ?? meshes.map((_, i) => [i])
  const flat = groups.flat()
  if (
    flat.length !== meshes.length ||
    new Set(flat).size !== meshes.length ||
    flat.some((i) => i < 0 || i >= meshes.length) ||
    groups.some((g) => g.length === 0) // an empty group → an object with no parts (names[undefined])
  )
    throw new Error(
      `write3mf: groups must reference each of the ${meshes.length} meshes exactly once`,
    )
  const total = meshes.reduce((a, m) => a + m.positions.length / 3 + m.triangles.length / 3, 0)

  return collect((zip) => {
    const addSmall = (name: string, text: string) => {
      const f = new ZipDeflate(name, { level: 6 })
      zip.add(f)
      f.push(strToU8(text), true)
    }
    const stream = (name: string, chunks: Generator<string>) => {
      const f = new ZipDeflate(name, { level: 6 })
      zip.add(f)
      let done = 0
      for (const s of chunks) {
        f.push(enc.encode(s))
        done += 20000
        onProgress?.(Math.min(1, done / total))
      }
      f.push(new Uint8Array(0), true)
    }

    addSmall('[Content_Types].xml', CONTENT_TYPES)
    addSmall('_rels/.rels', RELS)

    if (!inp.template) {
      stream('3D/3dmodel.model', plainChunks(meshes, names, inp.title, groups))
      addSmall(
        'swap-instructions.txt',
        swapInstructions(inp.title, inp.plan, inp.filaments, inp.print, inp.sizeMm),
      )
      return
    }

    // Center the model on a square bed (the slicer lets you move it after). The frame shares this
    // transform: it's authored in the same world coordinates as the main mesh, so one transform
    // centers both and the two objects stay registered.
    const bedCenter = (inp.bedMm ?? DEFAULT_BED_MM) / 2
    const tx = bedCenter - inp.sizeMm[0] / 2,
      ty = bedCenter - inp.sizeMm[1] / 2
    const transform = `1 0 0 0 1 0 0 0 1 ${num(tx)} ${num(ty)} 0`
    addSmall(
      '3D/3dmodel.model',
      wrapperModel(meshes.length, groups, inp.title, inp.template.application, transform),
    )
    addSmall('3D/_rels/3dmodel.model.rels', MODEL_RELS)
    stream('3D/Objects/object_1.model', objectsModel(meshes))
    addSmall(
      'Metadata/project_settings.config',
      projectConfigFor(inp.template, inp.filaments, inp.print).text,
    )
    addSmall(
      'Metadata/model_settings.config',
      modelSettings(names, groups, inp.groupNames, transform),
    )
    addSmall('Metadata/slice_info.config', sliceInfo(inp.filaments))
    addSmall('Metadata/custom_gcode_per_layer.xml', bambuSwaps(inp.plan, inp.filaments))
    addSmall(
      'swap-instructions.txt',
      swapInstructions(inp.title, inp.plan, inp.filaments, inp.print, inp.sizeMm),
    )
  })
}
