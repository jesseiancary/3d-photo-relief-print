import { useRef, useState } from 'react'

import { AppHeader } from '@/components/AppHeader'
import { Hint } from '@/components/Hint'
import { Panel } from '@/components/Panel'
import { Segmented } from '@/components/Segmented'
import { DEFAULT_LITHOPHANE_TEMPLATE, summarize } from '@/core/template'
import { baseLayers, layerTop } from '@/core/tones'
import { AdjustSection, computeAutoLevels } from '@/features/adjust'
import { useCropEditor } from '@/features/crop'
import { ExportCard } from '@/features/export'
import { FilamentsSection } from '@/features/filaments'
import { ImportPrompt } from '@/features/import'
import { PhotoSection } from '@/features/photo'
import { StackDiagram, SwapTable } from '@/features/plan'
import { PreviewCard, type View } from '@/features/preview'
import { PrintGeometrySection } from '@/features/print'
import { ProjectSection } from '@/features/project'
import { SlicerTemplateSection } from '@/features/template'
import { TonesSection } from '@/features/tones'
import {
  useCanvasPreview,
  useLibraryImport,
  usePreferences,
  usePrinter,
  useProject,
  useProjectHydration,
  useReliefEngine,
  useSettings,
  useStatus,
  useTemplate,
} from '@/hooks'
import { slug } from '@/lib/slug'
import { formatSize, MM_PER_IN } from '@/lib/units'

export default function App({ projectId }: { projectId?: string }) {
  const { status, say, clear } = useStatus()
  const { units, setUnits } = usePreferences()
  const { settings, defs, set, setFilaments, setMode, replaceSettings } = useSettings()
  const printer = usePrinter((patch) => set('print', patch), say)
  const project = useProject()
  const imp = useLibraryImport()
  const {
    template,
    templateId,
    templates,
    summary: tpl,
    isCustom,
    importTemplate,
    resetTemplate,
    selectTemplate,
  } = useTemplate(say)

  // In lithophane mode, export through the built-in lithophane template (100% infill, fine layers)
  // unless the user has imported their own. A custom template always wins.
  const effectiveTemplate =
    settings.mode === 'lithophane' && !isCustom ? DEFAULT_LITHOPHANE_TEMPLATE : template
  const effectiveSummary =
    settings.mode === 'lithophane' && !isCustom ? summarize(DEFAULT_LITHOPHANE_TEMPLATE) : tpl

  // Hydrating a saved project should keep its stored crop; this flag lets onImageLoad skip the reset
  // once, for the hydration load. Ordering matters: hydratingRef → onImageLoad → engine → hydration.
  const hydratingRef = useRef(false)
  const onImageLoad = () => {
    if (hydratingRef.current) {
      hydratingRef.current = false
      return
    }
    set('crop', defs.crop)
  }
  const engine = useReliefEngine({
    settings,
    template: effectiveTemplate,
    bedMm: printer.bedMm,
    say,
    clear,
    onImageLoad,
    skipSample: !!projectId,
  })
  useProjectHydration({
    projectId,
    hydratingRef,
    load: project.load,
    apply: (p) => {
      replaceSettings(p.settings)
      void engine.loadImage(p.image.blob, p.image.name)
      void selectTemplate(p.templateId)
    },
    say,
  })

  const onSaveProject = async () => {
    const blob = engine.getImageBlob()
    if (!blob || !engine.preview || !project.name.trim()) return
    await project.save({
      name: project.name.trim(),
      settings,
      templateId,
      imageBlob: blob,
      imageName: engine.imageName,
      preview: engine.preview,
    })
  }
  const onSaveExport = async () => {
    const le = engine.lastExport
    if (le) await project.saveExport(le.bytes, le.filename, le.triangles, le.settings)
  }

  const [view, setView] = useState<View>('print')
  const [dragging, setDragging] = useState(false)
  const [cropping, setCropping] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useCanvasPreview(canvasRef, engine.preview, view, cropping)

  const imgAspect = engine.imageSize ? engine.imageSize.w / engine.imageSize.h : 1
  const cropCtl = useCropEditor({
    imgAspect,
    crop: settings.crop,
    onChange: (rect) => set('crop', rect),
    fullFrame: defs.crop,
  })

  const autoLevels = () => {
    if (!engine.preview) return
    set('adjust', computeAutoLevels(engine.preview.hist))
  }

  const preview = engine.preview
  const p = settings.print
  const nBase = baseLayers(p)
  const actualBase = layerTop(nBase, p)
  const plan = preview?.plan
  const widthMm = preview?.widthMm ?? 0
  // The worker posts a lithophane-corrected footprint (one pitch smaller than the configured size) so the
  // readout/bed check match the exported mesh; use its height too, not just its width. Relief posts the
  // configured height, so this is unchanged there.
  const heightMm = preview?.heightMm ?? p.heightIn * MM_PER_IN
  const bedMm = printer.bedMm
  const tooBig = widthMm > bedMm || heightMm > bedMm
  const warnings = [...(plan?.warnings ?? [])]
  if (tooBig)
    warnings.push(
      `At ${formatSize(widthMm, units)} × ${formatSize(heightMm, units)} this is larger than the ${bedMm} mm bed.`,
    )

  return (
    <>
      <AppHeader />
      <div className="mx-auto max-w-360 px-4 pb-12 pt-4">
        <h1 className="sr-only">Photo Relief</h1>
        {imp.pending && (
          <div className="pb-4">
            <ImportPrompt
              profiles={imp.counts.profiles}
              template={imp.counts.template}
              busy={imp.busy}
              error={imp.error}
              onImport={imp.run}
              onDismiss={imp.dismiss}
            />
          </div>
        )}

        <main className="grid grid-cols-1 items-start gap-5 side:grid-cols-[minmax(300px,370px)_minmax(0,1fr)]">
          <aside className="grid gap-3" aria-label="Settings">
            <Segmented
              label="Output mode"
              value={settings.mode}
              options={[
                { value: 'relief', label: 'Relief' },
                { value: 'lithophane', label: 'Lithophane' },
              ]}
              onChange={setMode}
            />

            <PhotoSection
              isSample={engine.isSample}
              imageName={engine.imageName}
              dragging={dragging}
              setDragging={setDragging}
              onFiles={engine.onFiles}
            />

            <PrintGeometrySection
              print={p}
              defaults={defs.print}
              litho={settings.mode === 'lithophane'}
              lithophane={settings.lithophane}
              lithophaneDefaults={defs.lithophane}
              onLithophaneChange={(patch) => set('lithophane', patch)}
              nBase={nBase}
              actualBase={actualBase}
              heightMm={heightMm}
              widthMm={widthMm}
              units={units}
              onUnitsChange={setUnits}
              printers={printer.printers}
              printerId={printer.printerId}
              onSelectPrinter={printer.selectPrinter}
              onChange={(patch) => set('print', patch)}
            />

            <AdjustSection
              adjust={settings.adjust}
              defaults={defs.adjust}
              canAutoLevel={!!preview}
              onChange={(patch) => set('adjust', patch)}
              onAutoLevels={autoLevels}
            />

            <TonesSection
              mode={settings.mode}
              tones={settings.tones}
              defaults={defs.tones}
              filamentCount={settings.filaments.length}
              onChange={(patch) => set('tones', patch)}
              lithophane={settings.lithophane}
              lithophaneDefaults={defs.lithophane}
              print={p}
              onLithophaneChange={(patch) => set('lithophane', patch)}
            />

            <FilamentsSection
              mode={settings.mode}
              lithophane={settings.lithophane}
              onLithophaneChange={(patch) => set('lithophane', patch)}
              filaments={settings.filaments}
              bands={plan?.bands ?? null}
              print={p}
              onChange={setFilaments}
              onStatus={(t) => say(t)}
            />

            <SlicerTemplateSection
              summary={effectiveSummary}
              isCustom={isCustom}
              filamentCount={settings.mode === 'lithophane' ? 1 : settings.filaments.length}
              onImport={importTemplate}
              onReset={resetTemplate}
              templates={templates}
              templateId={templateId}
              onSelect={selectTemplate}
            />

            <ProjectSection
              isAuthed={project.isAuthed}
              projectId={project.projectId}
              name={project.name}
              onName={project.setName}
              busy={project.busy}
              error={project.error}
              canSave={!!engine.preview}
              onSave={onSaveProject}
              exports={project.exports}
              lastExport={engine.lastExport}
              onSaveExport={onSaveExport}
              onRemoveExport={project.removeExport}
            />
          </aside>

          <section
            className="grid min-w-0 gap-3.5 max-side:-order-1 side:sticky side:top-[calc(env(safe-area-inset-top,0px)+64px)]"
            aria-label="Preview and Export"
          >
            <PreviewCard
              view={view}
              setView={setView}
              hasPreview={!!preview}
              plan={plan}
              widthMm={widthMm}
              heightIn={p.heightIn}
              units={units}
              imageUrl={engine.imageUrl}
              isSample={engine.isSample}
              dragging={dragging}
              setDragging={setDragging}
              onFiles={engine.onFiles}
              canvasRef={canvasRef}
              cropping={cropping}
              setCropping={setCropping}
              crop={settings.crop}
              onCrop={(rect) => set('crop', rect)}
              cropCtl={cropCtl}
            />

            {warnings.length > 0 && (
              <ul className="m-0 grid list-none gap-1.5 p-0" aria-live="polite">
                {warnings.map((w) => (
                  <li
                    key={w}
                    className="rounded-control bg-warn-bg px-3 py-2 text-body text-warn-ink"
                  >
                    {w}
                  </li>
                ))}
              </ul>
            )}

            {plan && preview && settings.mode !== 'lithophane' && (
              <div className="grid grid-cols-1 gap-3.5 wide:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                <Panel title="Tones">
                  <StackDiagram
                    plan={plan}
                    filaments={settings.filaments}
                    counts={preview.counts}
                  />
                </Panel>
                <Panel title="Filament Swaps">
                  <SwapTable plan={plan} filaments={settings.filaments} />
                  <Hint className="num">
                    Slicer: {p.layerMm} mm layers · {p.firstLayerMm} mm first layer · 100% infill ·
                    1 wall
                  </Hint>
                </Panel>
              </div>
            )}

            <ExportCard
              title={engine.title}
              setTitle={engine.setTitle}
              namePlaceholder={slug(engine.imageName)}
              busy={engine.busy}
              status={status}
              canExport={!!preview}
              printerName={effectiveSummary.printer}
              usingWorker={engine.usingWorker}
              onExport={() => engine.doExport()}
              onPlainExport={() => engine.doExport(true)}
              onWedge={settings.mode === 'lithophane' ? undefined : engine.doWedge}
            />
          </section>
        </main>
      </div>
    </>
  )
}
