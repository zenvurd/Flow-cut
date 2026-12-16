import { useEffect, useState, useRef, useCallback, memo, lazy, Suspense } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  Blend,
  Captions,
  ChevronLeft,
  Copy,
  Crop,
  Film,
  Mic,
  Monitor,
  Palette,
  Plus,
  Scissors,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sticker,
  Trash2,
  Type,
  Volume2,
  WandSparkles,
  X,
} from 'lucide-react'
import { createLogger, createOperationId } from '@/shared/logging/logger'
import { i18n } from '@/i18n'
import type { ImperativePanelHandle } from 'react-resizable-panels'
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable'
import { ErrorBoundary } from '@/components/error-boundary'
import { Toolbar } from './toolbar'
import { MediaSidebar } from './media-sidebar'
import { PropertiesSidebar } from './properties-sidebar'
import { PreviewArea } from './preview-area'
import { MotionPreviewArea, MotionTimelineDock } from './compose-workspace/compose-layout'
import { InteractionLockRegion } from './interaction-lock-region'
import { AudioMeterPanel } from './audio-meter-panel'
import {
  importTimeline,
  importBentoLayoutDialog,
  importFillerRemovalDialog,
  importReverseConformDialog,
  importSilenceRemovalDialog,
  useBentoLayoutDialogStore,
  useFillerRemovalDialogStore,
  useReverseConformDialogStore,
  useSilenceRemovalDialogStore,
} from '@/features/editor/deps/timeline-ui'
import { toast } from 'sonner'
import { useEditorHotkeys } from '@/features/editor/hooks/use-editor-hotkeys'
import { useAutoSave } from '../hooks/use-auto-save'
import {
  useTimelineShortcuts,
  useTransitionBreakageNotifications,
} from '@/features/editor/deps/timeline-hooks'
import { initTransitionChainSubscription } from '@/features/editor/deps/timeline-subscriptions'
import * as timelineStoreModule from '@/features/editor/deps/timeline-store'
import {
  createOverlayLayerTrack,
  createTextTemplateItem,
  getDefaultGeneratedLayerDurationInFrames,
} from '@/features/editor/deps/timeline-utils'
import { importBundleExportDialog } from '@/features/editor/deps/project-bundle'
import { useMediaLibraryStore } from '@/features/editor/deps/media-library'
import { useSettingsStore } from '@/features/editor/deps/settings'
import { useMaskEditorStore } from '@/features/editor/deps/preview'
import { usePlaybackStore } from '@/shared/state/playback'
import { useEditorStore } from '@/shared/state/editor'
import { useSelectionStore } from '@/shared/state/selection'
import { clearPreviewAudioCache } from '@/features/editor/deps/composition-runtime'
import { useProjectStore } from '@/features/editor/deps/projects'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import {
  importExportDialog,
  importExportsDialog,
  RenderQueuePersistence,
  RenderQueueRunner,
  useRenderQueueStore,
} from '@/features/editor/deps/export-contract'
import { getEditorLayout, getEditorLayoutCssVars } from '@/config/editor-layout'
import { EDITOR_WORKSPACE_TIMELINE_SIZE, type EditorWorkspaceId } from '@/config/editor-workspaces'
import {
  createProjectUpgradeBackup,
  formatProjectUpgradeBackupName,
} from '@/features/editor/deps/projects'
import { useClearKeyframesDialogStore } from '@/shared/state/clear-keyframes-dialog'
import { useTtsGenerateDialogStore } from '@/shared/state/tts-generate-dialog'
import { useProjectMediaMatchDialogStore } from '@/shared/state/project-media-match-dialog'
import { rememberLastEditorProjectId } from '@/shared/projects/last-editor-project'
import {
  importEmbeddedSubtitleTrackPickerHost,
  importSubtitleScanProgressDialog,
  useEmbeddedSubtitlePickerStore,
  useSubtitleScanProgressStore,
} from '@/features/editor/deps/media-library'
import { IoDragReadout } from '@/shared/timeline/io-range'
import type { TextItem } from '@/types/timeline'

const {
  loadTimeline,
  saveTimeline,
  toggleSnap,
  useTimelineSettingsStore,
  useItemsStore,
  addItemOnNewTrack,
} = timelineStoreModule

const logger = createLogger('Editor')
const LazyTimeline = lazy(() => importTimeline().then(({ Timeline }) => ({ default: Timeline })))
const LazyColorGradingDock = lazy(() =>
  import('./color-grading-dock').then(({ ColorGradingDock }) => ({ default: ColorGradingDock })),
)
const LazyColorTimelineNavigator = lazy(() =>
  import('./color-timeline-navigator').then(({ ColorTimelineNavigator }) => ({
    default: ColorTimelineNavigator,
  })),
)
const EDITOR_PROJECT_ROUTE_ID = '/editor/$projectId'

type MobileSectionId =
  | 'media'
  | 'edit'
  | 'audio'
  | 'text'
  | 'captions'
  | 'effects'
  | 'ai'
  | 'canvas'

type MobileDrawerState =
  | { kind: 'media'; title: string }
  | { kind: 'properties'; title: string }
  | { kind: 'color'; title: string }

type MediaSidebarTabId =
  | 'media'
  | 'text'
  | 'shapes'
  | 'effects'
  | 'transitions'
  | 'lottie'
  | 'transcript'
  | 'ai'

const MOBILE_DOCK_SECTIONS: ReadonlyArray<{
  id: MobileSectionId
  label: string
  icon: typeof Film
}> = [
  { id: 'media', label: 'Media', icon: Film },
  { id: 'edit', label: 'Edit', icon: Scissors },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'captions', label: 'Captions', icon: Captions },
  { id: 'effects', label: 'Effects', icon: Sparkles },
  { id: 'ai', label: 'AI Tools', icon: WandSparkles },
  { id: 'canvas', label: 'Canvas', icon: Square },
]

function useViewportSize() {
  const [size, setSize] = useState(() => {
    if (typeof window === 'undefined') {
      return { width: 1280, height: 800 }
    }
    return { width: window.innerWidth, height: window.innerHeight }
  })

  useEffect(() => {
    const update = () => {
      setSize((prev) => {
        const width = window.innerWidth
        const height = window.innerHeight
        if (prev.width === width && prev.height === height) return prev
        return { width, height }
      })
    }

    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', update)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('orientationchange', update)
    }
  }, [])

  return size
}

function workspaceTimelineSizeStorageKey(workspace: EditorWorkspaceId): string {
  return `editor:workspaceTimelineSize:${workspace}`
}

function loadWorkspaceTimelineSize(workspace: EditorWorkspaceId): number | null {
  try {
    const raw = localStorage.getItem(workspaceTimelineSizeStorageKey(workspace))
    if (raw === null) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

function saveWorkspaceTimelineSize(workspace: EditorWorkspaceId, size: number): void {
  try {
    localStorage.setItem(workspaceTimelineSizeStorageKey(workspace), String(size))
  } catch {
    /* noop */
  }
}
const LazyExportDialog = lazy(() =>
  importExportDialog().then((module) => ({
    default: module.ExportDialog,
  })),
)
const LazyBundleExportDialog = lazy(() =>
  importBundleExportDialog().then((module) => ({
    default: module.BundleExportDialog,
  })),
)
const LazyExportsDialog = lazy(() =>
  importExportsDialog().then((module) => ({
    default: module.ExportsDialog,
  })),
)
const LazyClearKeyframesDialog = lazy(() =>
  import('@/features/editor/components/clear-keyframes-dialog').then((module) => ({
    default: module.ClearKeyframesDialog,
  })),
)
const LazyTtsGenerateDialog = lazy(() =>
  import('@/features/editor/components/tts-generate-dialog').then((module) => ({
    default: module.TtsGenerateDialog,
  })),
)
const LazyProjectMediaMatchDialog = lazy(() =>
  import('@/features/editor/components/project-media-match-dialog').then((module) => ({
    default: module.ProjectMediaMatchDialog,
  })),
)
const LazyEmbeddedSubtitleTrackPickerHost = lazy(() =>
  importEmbeddedSubtitleTrackPickerHost().then((module) => ({
    default: module.EmbeddedSubtitleTrackPickerHost,
  })),
)
const LazySubtitleScanProgressDialog = lazy(() =>
  importSubtitleScanProgressDialog().then((module) => ({
    default: module.SubtitleScanProgressDialog,
  })),
)
const LazyBentoLayoutDialog = lazy(() =>
  importBentoLayoutDialog().then((module) => ({
    default: module.BentoLayoutDialog,
  })),
)
const LazyReverseConformDialog = lazy(() =>
  importReverseConformDialog().then((module) => ({
    default: module.ReverseConformDialog,
  })),
)
const LazySilenceRemovalDialog = lazy(() =>
  importSilenceRemovalDialog().then((module) => ({
    default: module.SilenceRemovalDialog,
  })),
)
const LazyFillerRemovalDialog = lazy(() =>
  importFillerRemovalDialog().then((module) => ({
    default: module.FillerRemovalDialog,
  })),
)
function preloadExportDialog() {
  return importExportDialog()
}

function preloadBundleExportDialog() {
  return importBundleExportDialog()
}

/** Project metadata passed from route loader (timeline loaded separately via loadTimeline) */
interface EditorProps {
  projectId: string
  project: {
    id: string
    name: string
    width: number
    height: number
    fps: number
    backgroundColor?: string
  }
  migration: {
    storedSchemaVersion: number
    currentSchemaVersion: number
    requiresUpgrade: boolean
  }
}

/**
 * Tracks the in-flight (or completed) upgrade-backup job per project. Module-
 * scoped so it survives StrictMode's double effect invocation and any remount —
 * the async create can't be cancelled once started, so without this the
 * auto-backup would run twice and create duplicate backups. Keyed by projectId
 * so a re-running effect for the same still-pending project reuses the existing
 * job and can transition out of the pending state, instead of a one-shot guard
 * that would leave the project stuck on the "upgrading" placeholder forever.
 */
const startedUpgradeBackups = new Map<string, Promise<void>>()

/**
 * Video Editor entrypoint.
 * Legacy projects are upgraded automatically: a backup on the original schema is
 * snapshotted first (best-effort safety net), then the editor loads. No prompt.
 */
export const Editor = memo(function Editor({ projectId, project, migration }: EditorProps) {
  const { t } = useTranslation()
  const [upgradeApproved, setUpgradeApproved] = useState(!migration.requiresUpgrade)
  const backupName = formatProjectUpgradeBackupName(
    project.name,
    migration.storedSchemaVersion,
    migration.currentSchemaVersion,
  )

  // Latest projectId, so a backup that finishes after the user navigated away
  // only approves the project it was actually started for.
  const currentProjectIdRef = useRef(projectId)
  currentProjectIdRef.current = projectId

  useEffect(() => {
    setUpgradeApproved(!migration.requiresUpgrade)
  }, [migration.requiresUpgrade, projectId])

  // Auto-backup then auto-upgrade. The backup keeps the pre-upgrade project on its
  // original schema; loading proceeds regardless so the user is never blocked.
  useEffect(() => {
    if (!migration.requiresUpgrade || upgradeApproved) return

    // Reuse this project's in-flight job (StrictMode re-invokes effects, and the
    // async create can't be cancelled once started) rather than bailing out
    // permanently — re-running the effect for the same still-pending project
    // must still be able to transition out of the placeholder state.
    const jobProjectId = projectId
    let job = startedUpgradeBackups.get(jobProjectId)
    if (!job) {
      job = (async () => {
        const opId = createOperationId()
        const event = logger.startEvent('project.upgradeBackup', opId)
        event.merge({
          projectId: jobProjectId,
          fromVersion: migration.storedSchemaVersion,
          toVersion: migration.currentSchemaVersion,
        })
        try {
          const backup = await createProjectUpgradeBackup(jobProjectId, {
            fromVersion: migration.storedSchemaVersion,
            toVersion: migration.currentSchemaVersion,
            backupName,
          })
          event.success({ status: 'created', backupName: backup.name })
          toast.success(t('editor.editor.backupCreated'), { description: backup.name })
        } catch (error) {
          event.failure(error, { status: 'failed' })
          toast.error(t('editor.editor.backupFailed'), {
            description: error instanceof Error ? error.message : t('editor.editor.tryAgain'),
          })
        }
      })()
      startedUpgradeBackups.set(jobProjectId, job)
    }

    let active = true
    void job.then(() => {
      // Only approve the upgrade for the project this job was started for; a late
      // completion after navigation must not unblock a different project.
      if (active && currentProjectIdRef.current === jobProjectId) {
        setUpgradeApproved(true)
      }
    })
    return () => {
      active = false
    }
  }, [
    migration.requiresUpgrade,
    migration.storedSchemaVersion,
    migration.currentSchemaVersion,
    upgradeApproved,
    projectId,
    backupName,
    t,
  ])

  if (!upgradeApproved) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-sm text-muted-foreground">
          {t('editor.editor.upgrading', { defaultValue: 'Upgrading project…' })}
        </div>
      </div>
    )
  }

  return <LoadedEditor projectId={projectId} project={project} migration={migration} />
})

const EditorDialogHost = memo(function EditorDialogHost({ projectId }: { projectId: string }) {
  const clearKeyframesDialogOpen = useClearKeyframesDialogStore((s) => s.isOpen)
  const ttsGenerateDialogOpen = useTtsGenerateDialogStore((s) => s.isOpen)
  const projectMediaMatchDialogOpen = useProjectMediaMatchDialogStore(
    (s) => s.isOpen && s.projectId === projectId,
  )
  const embeddedSubtitlePickerOpen = useEmbeddedSubtitlePickerStore((s) => s.media !== null)
  const subtitleScanProgressOpen = useSubtitleScanProgressStore((s) => s.open)

  return (
    <>
      {clearKeyframesDialogOpen && (
        <Suspense fallback={null}>
          <LazyClearKeyframesDialog />
        </Suspense>
      )}
      {projectMediaMatchDialogOpen && (
        <Suspense fallback={null}>
          <LazyProjectMediaMatchDialog projectId={projectId} />
        </Suspense>
      )}
      {ttsGenerateDialogOpen && (
        <Suspense fallback={null}>
          <LazyTtsGenerateDialog />
        </Suspense>
      )}
      {embeddedSubtitlePickerOpen && (
        <Suspense fallback={null}>
          <LazyEmbeddedSubtitleTrackPickerHost />
        </Suspense>
      )}
      {subtitleScanProgressOpen && (
        <Suspense fallback={null}>
          <LazySubtitleScanProgressDialog />
        </Suspense>
      )}
    </>
  )
})

const TimelineDialogHost = memo(function TimelineDialogHost() {
  const bentoLayoutOpen = useBentoLayoutDialogStore((s) => s.isOpen)
  const reverseConformOpen = useReverseConformDialogStore((s) => s.request !== null)
  const silenceRemovalOpen = useSilenceRemovalDialogStore((s) => s.isOpen)
  const fillerRemovalOpen = useFillerRemovalDialogStore((s) => s.isOpen)

  return (
    <>
      {bentoLayoutOpen && (
        <Suspense fallback={null}>
          <LazyBentoLayoutDialog />
        </Suspense>
      )}
      {reverseConformOpen && (
        <Suspense fallback={null}>
          <LazyReverseConformDialog />
        </Suspense>
      )}
      {silenceRemovalOpen && (
        <Suspense fallback={null}>
          <LazySilenceRemovalDialog />
        </Suspense>
      )}
      {fillerRemovalOpen && (
        <Suspense fallback={null}>
          <LazyFillerRemovalDialog />
        </Suspense>
      )}
    </>
  )
})

const AutoSaveController = memo(function AutoSaveController({
  onSave,
}: {
  onSave: () => Promise<void>
}) {
  const isDirty = useTimelineSettingsStore((s) => s.isDirty)
  useAutoSave({ isDirty, onSave })
  return null
})

const TimelineShortcutsController = memo(function TimelineShortcutsController() {
  useTimelineShortcuts()
  return null
})

export const LoadedEditor = memo(function LoadedEditor({
  projectId,
  project,
  migration,
}: EditorProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [bundleExportDialogOpen, setBundleExportDialogOpen] = useState(false)
  const [renderQueueOpen, setRenderQueueOpen] = useState(false)
  const renderQueueActiveCount = useRenderQueueStore(
    (s) => s.jobs.filter((j) => j.status === 'queued' || j.status === 'rendering').length,
  )
  const [bundleFileHandle, setBundleFileHandle] = useState<FileSystemFileHandle | undefined>()
  const editorDensity = useSettingsStore((s) => s.editorDensity)
  const snapEnabledPreference = useSettingsStore((s) => s.snapEnabled)
  const editorLayout = getEditorLayout(editorDensity)
  const editorLayoutCssVars = getEditorLayoutCssVars(editorLayout)
  const syncSidebarLayout = useEditorStore((s) => s.syncSidebarLayout)
  const propertiesFullColumn = useEditorStore((s) => s.propertiesFullColumn)
  const mediaFullColumn = useEditorStore((s) => s.mediaFullColumn)
  const workspace = useEditorStore((s) => s.workspace)
  const leftSidebarOpen = useEditorStore((s) => s.leftSidebarOpen)
  const rightSidebarOpen = useEditorStore((s) => s.rightSidebarOpen)
  const isMaskEditingActive = useMaskEditorStore((s) => s.isEditing)
  const hasRefreshedMigrationStateRef = useRef(false)
  const timelinePanelRef = useRef<ImperativePanelHandle>(null)
  const previousWorkspaceRef = useRef(workspace)

  // Responsive mobile layout state (< 1024px)
  const viewport = useViewportSize()
  const isMobileViewport = viewport.width < 1024
  const isPortraitViewport = viewport.height >= viewport.width
  const [activeMobileSection, setActiveMobileSection] = useState<MobileSectionId | null>(null)
  const [mobileDrawer, setMobileDrawer] = useState<MobileDrawerState | null>(null)
  const prevLeftSidebarOpenRef = useRef(leftSidebarOpen)
  const prevRightSidebarOpenRef = useRef(rightSidebarOpen)

  // Guard against concurrent saves (e.g., spamming Ctrl+S)
  const isSavingRef = useRef(false)

  const openMobileMediaDrawer = useCallback((tab: MediaSidebarTabId, title: string) => {
    const editorState = useEditorStore.getState()
    editorState.setActiveTab(tab)
    if (!editorState.leftSidebarOpen) {
      editorState.toggleLeftSidebar()
    }
    setMobileDrawer({ kind: 'media', title })
  }, [])

  const openMobilePropertiesDrawer = useCallback((title: string) => {
    const editorState = useEditorStore.getState()
    if (!editorState.rightSidebarOpen) {
      editorState.toggleRightSidebar()
    }
    setMobileDrawer({ kind: 'properties', title })
  }, [])

  const openMobileColorDrawer = useCallback((title: string) => {
    setMobileDrawer({ kind: 'color', title })
  }, [])

  const handleSelectMobileSection = useCallback((sectionId: MobileSectionId) => {
    setActiveMobileSection((prev) => (prev === sectionId ? null : sectionId))
  }, [])

  // Keep sidebars closed by default when entering mobile viewport without a drawer open
  useEffect(() => {
    if (!isMobileViewport || mobileDrawer !== null) return
    const editorState = useEditorStore.getState()
    if (editorState.leftSidebarOpen) {
      editorState.toggleLeftSidebar()
    }
    if (editorState.rightSidebarOpen) {
      editorState.toggleRightSidebar()
    }
  }, [isMobileViewport, mobileDrawer])

  // If user collapses sidebar via internal chevron while open on mobile, close drawer
  useEffect(() => {
    const wasLeftOpen = prevLeftSidebarOpenRef.current
    const wasRightOpen = prevRightSidebarOpenRef.current
    prevLeftSidebarOpenRef.current = leftSidebarOpen
    prevRightSidebarOpenRef.current = rightSidebarOpen

    if (!isMobileViewport || !mobileDrawer) return

    if (wasLeftOpen && !leftSidebarOpen && mobileDrawer.kind === 'media') {
      setMobileDrawer(null)
    }

    if (wasRightOpen && !rightSidebarOpen && mobileDrawer.kind === 'properties') {
      setMobileDrawer(null)
    }
  }, [isMobileViewport, leftSidebarOpen, rightSidebarOpen, mobileDrawer])

  // Mobile sub-tool handlers
  const handleMobileSplit = useCallback(() => {
    const { selectedItemIds } = useSelectionStore.getState()
    const { items } = useItemsStore.getState()
    const currentFrame = usePlaybackStore.getState().currentFrame

    const spanningSelected = items.filter(
      (item) =>
        selectedItemIds.includes(item.id) &&
        item.from < currentFrame &&
        item.from + item.durationInFrames > currentFrame,
    )
    const targets =
      spanningSelected.length > 0
        ? spanningSelected
        : items.filter(
            (item) => item.from < currentFrame && item.from + item.durationInFrames > currentFrame,
          )

    if (targets.length === 0) {
      toast.info('Move playhead inside a clip to split')
      return
    }

    const storeModuleRecord = timelineStoreModule as unknown as Record<string, unknown>
    const itemsStoreRecord = useItemsStore.getState() as unknown as Record<string, unknown>
    const splitFn =
      typeof storeModuleRecord.splitItem === 'function'
        ? (storeModuleRecord.splitItem as (id: string, frame: number) => void)
        : typeof itemsStoreRecord.splitItem === 'function'
          ? (itemsStoreRecord.splitItem as (id: string, frame: number) => void)
          : null

    if (splitFn) {
      for (const target of targets) {
        splitFn(target.id, currentFrame)
      }
      return
    }

    toast.info('Select a clip at the playhead to split')
  }, [])

  const handleMobileDelete = useCallback(() => {
    const { selectedItemIds, selectItems } = useSelectionStore.getState()
    if (selectedItemIds.length === 0) {
      toast.info('Select a clip to delete')
      return
    }

    const storeModuleRecord = timelineStoreModule as unknown as Record<string, unknown>
    const itemsStoreRecord = useItemsStore.getState() as unknown as Record<string, unknown>
    const removeFn =
      typeof storeModuleRecord.removeItems === 'function'
        ? (storeModuleRecord.removeItems as (ids: string[]) => void)
        : typeof storeModuleRecord.deleteItems === 'function'
          ? (storeModuleRecord.deleteItems as (ids: string[]) => void)
          : typeof itemsStoreRecord.removeItems === 'function'
            ? (itemsStoreRecord.removeItems as (ids: string[]) => void)
            : typeof itemsStoreRecord.deleteItems === 'function'
              ? (itemsStoreRecord.deleteItems as (ids: string[]) => void)
              : null

    if (removeFn) {
      removeFn(selectedItemIds)
      selectItems([])
      return
    }

    if (typeof itemsStoreRecord.setItems === 'function') {
      const selectedSet = new Set(selectedItemIds)
      const remaining = useItemsStore
        .getState()
        .items.filter((item) => !selectedSet.has(item.id))
      ;(itemsStoreRecord.setItems as (items: typeof remaining) => void)(remaining)
      selectItems([])
    }
  }, [])

  const handleMobileDuplicate = useCallback(() => {
    const { selectedItemIds } = useSelectionStore.getState()
    if (selectedItemIds.length === 0) {
      toast.info('Select a clip to duplicate')
      return
    }

    const storeModuleRecord = timelineStoreModule as unknown as Record<string, unknown>
    const itemsStoreRecord = useItemsStore.getState() as unknown as Record<string, unknown>
    const duplicateFn =
      typeof storeModuleRecord.duplicateItems === 'function'
        ? (storeModuleRecord.duplicateItems as (ids: string[]) => void)
        : typeof itemsStoreRecord.duplicateItems === 'function'
          ? (itemsStoreRecord.duplicateItems as (ids: string[]) => void)
          : null

    if (duplicateFn) {
      duplicateFn(selectedItemIds)
      return
    }

    const { items, tracks } = useItemsStore.getState()
    const { activeTrackId, selectItems, setActiveTrack } = useSelectionStore.getState()
    const selectedSet = new Set(selectedItemIds)
    const selectedItems = items.filter((item) => selectedSet.has(item.id))
    const newTrack = createOverlayLayerTrack({ tracks, activeTrackId })
    if (selectedItems.length > 0 && newTrack) {
      const first = selectedItems[0]
      if (first) {
        const cloned = {
          ...first,
          id: crypto.randomUUID(),
          trackId: newTrack.trackId,
          from: first.from + first.durationInFrames,
        }
        addItemOnNewTrack(cloned, newTrack.tracks)
        setActiveTrack(newTrack.trackId)
        selectItems([cloned.id])
      }
    }
  }, [])

  const handleOpenKokoroVoice = useCallback(() => {
    const ttsStore = useTtsGenerateDialogStore.getState() as unknown as Record<string, unknown>
    if (typeof ttsStore.open === 'function') {
      ;(ttsStore.open as () => void)()
    } else if (typeof ttsStore.openDialog === 'function') {
      ;(ttsStore.openDialog as () => void)()
    } else if (typeof ttsStore.setOpen === 'function') {
      ;(ttsStore.setOpen as (open: boolean) => void)(true)
    } else {
      useTtsGenerateDialogStore.setState({ isOpen: true })
    }
  }, [])

  const handleMobileAddText = useCallback(() => {
    const { tracks } = useItemsStore.getState()
    const { fps } = useTimelineSettingsStore.getState()
    const { activeTrackId, selectItems, setActiveTrack } = useSelectionStore.getState()
    const currentProject = useProjectStore.getState().currentProject
    const newTrack = createOverlayLayerTrack({ tracks, activeTrackId })

    if (!newTrack) {
      logger.warn('No available track for text item')
      return
    }

    const durationInFrames = getDefaultGeneratedLayerDurationInFrames(fps)
    const canvasWidth = currentProject?.metadata.width ?? DEFAULT_PROJECT_WIDTH
    const canvasHeight = currentProject?.metadata.height ?? DEFAULT_PROJECT_HEIGHT

    const textItem: TextItem = createTextTemplateItem({
      placement: {
        trackId: newTrack.trackId,
        from: Math.max(0, usePlaybackStore.getState().currentFrame),
        durationInFrames,
        canvasWidth,
        canvasHeight,
        fps,
      },
      text: t('editor.textSection.defaultText'),
    })

    addItemOnNewTrack(textItem, newTrack.tracks)
    setActiveTrack(newTrack.trackId)
    selectItems([textItem.id])
    openMobilePropertiesDrawer('Text Inspector')
  }, [openMobilePropertiesDrawer, t])

  const handleOpenTextMotion = useCallback(() => {
    const editorState = useEditorStore.getState() as unknown as Record<string, unknown>
    if (typeof editorState.setClipInspectorTab === 'function') {
      ;(editorState.setClipInspectorTab as (tab: string) => void)('motion')
    }
    openMobilePropertiesDrawer('Text Motion')
  }, [openMobilePropertiesDrawer])

  const handleSetCanvasRatio = useCallback(
    async (target: '9:16' | '16:9') => {
      const storeState = useProjectStore.getState()
      const current = storeState.currentProject
      const currentWidth = current?.metadata.width ?? project.width
      const currentHeight = current?.metadata.height ?? project.height
      const longSide = Math.max(currentWidth, currentHeight)
      const shortSide = Math.min(currentWidth, currentHeight)
      const is16by9Like = longSide > 0 && Math.abs(shortSide / longSide - 9 / 16) < 0.02

      const nextWidth =
        target === '9:16' ? (is16by9Like ? shortSide : 1080) : is16by9Like ? longSide : 1920
      const nextHeight =
        target === '9:16' ? (is16by9Like ? longSide : 1920) : is16by9Like ? shortSide : 1080

      if (current) {
        storeState.setCurrentProject({
          ...current,
          metadata: {
            ...current.metadata,
            width: nextWidth,
            height: nextHeight,
          },
          updatedAt: Date.now(),
        })
      }

      const storeRecord = storeState as unknown as Record<string, unknown>
      if (typeof storeRecord.updateProject === 'function') {
        try {
          await (
            storeRecord.updateProject as (
              id: string,
              data: { width: number; height: number },
            ) => Promise<void>
          )(projectId, { width: nextWidth, height: nextHeight })
        } catch {
          // Live canvas metadata is already updated
        }
      }

      toast.success(`Canvas set to ${target} (${nextWidth}×${nextHeight})`)
    },
    [project.height, project.width, projectId],
  )

  const handleOpenCanvasProperties = useCallback(() => {
    const selectionState = useSelectionStore.getState() as unknown as Record<string, unknown>
    if (typeof selectionState.selectItems === 'function') {
      ;(selectionState.selectItems as (ids: string[]) => void)([])
    }
    if (typeof selectionState.selectMarker === 'function') {
      ;(selectionState.selectMarker as (id: string | null) => void)(null)
    }
    if (typeof selectionState.selectTransition === 'function') {
      ;(selectionState.selectTransition as (id: string | null) => void)(null)
    }
    openMobilePropertiesDrawer('Background & Ratio')
  }, [openMobilePropertiesDrawer])

  useEffect(() => {
    hasRefreshedMigrationStateRef.current = false
  }, [projectId])

  useEffect(() => {
    rememberLastEditorProjectId(projectId)
  }, [projectId])

  // Initialize transition chain subscription (pre-computes chains from timeline data)
  // This subscription recomputes chains when items/transitions change - deferred to idle
  // time so it doesn't compete with the initial editor render.
  useEffect(() => {
    let unsubscribe: (() => void) | undefined
    const id = requestIdleCallback(() => {
      unsubscribe = initTransitionChainSubscription()
    })
    return () => {
      cancelIdleCallback(id)
      unsubscribe?.()
    }
  }, [])

  // Preload export dialogs during idle time so they open instantly.
  useEffect(() => {
    const id = requestIdleCallback(() => {
      // Best-effort idle preloads: swallow rejections (offline chunk load, or
      // the dynamic import racing test-environment teardown). The real load
      // happens later via lazy() at render time with its own error boundary.
      void preloadExportDialog().catch(() => {})
      void preloadBundleExportDialog().catch(() => {})
    })
    return () => cancelIdleCallback(id)
  }, [])

  // Prewarm effect preview thumbnails during idle time without making the
  // effects feature part of the initial editor route chunk.
  useEffect(() => {
    const id = requestIdleCallback(() => {
      // Best-effort prewarm — ignore failures, including the import() promise
      // rejecting when it resolves after the test environment is torn down.
      void import('@/features/editor/deps/effects-contract')
        .then((module) => module.prewarmEffectPreviews())
        .catch(() => {})
    })
    return () => cancelIdleCallback(id)
  }, [])

  // Initialize timeline from project data (or create default tracks for new projects).
  useEffect(() => {
    const { setCurrentProject: setMediaProject, loadMediaItems } = useMediaLibraryStore.getState()
    const { setCurrentProject } = useProjectStore.getState()
    const playbackStore = usePlaybackStore.getState()

    // Clear stale scrub preview from previous editor sessions.
    // A non-null previewFrame puts preview into "scrubbing" mode, which can
    // defer media URL resolution during project open.
    playbackStore.setPreviewFrame(null)

    // Set current project context for media library (v3: project-scoped media)
    setMediaProject(projectId)
    void loadMediaItems().catch((error) => {
      logger.error('Failed to load media library:', error)
    })

    // Set current project in project store for properties panel
    setCurrentProject({
      id: project.id,
      name: project.name,
      description: '',
      duration: 0,
      schemaVersion: migration.currentSchemaVersion,
      metadata: {
        width: project.width,
        height: project.height,
        fps: project.fps,
        backgroundColor: project.backgroundColor,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })

    // Load timeline from IndexedDB - single source of truth for all timeline state
    let cancelled = false

    void (async () => {
      try {
        await loadTimeline(projectId, { allowProjectUpgrade: migration.requiresUpgrade })

        if (cancelled || !migration.requiresUpgrade || hasRefreshedMigrationStateRef.current) {
          return
        }

        hasRefreshedMigrationStateRef.current = true

        // Refresh the editor route metadata once the approved legacy project has
        // opened successfully so future reopens do not briefly show the upgrade prompt.
        await router.invalidate({
          filter: (match) =>
            match.routeId === EDITOR_PROJECT_ROUTE_ID && match.params.projectId === projectId,
        })
      } catch (error) {
        logger.error('Failed to load timeline:', error)
      }
    })()

    // Cleanup: clear project context, stop playback, and release blob URLs when leaving editor
    return () => {
      cancelled = true
      const cleanupPlaybackStore = usePlaybackStore.getState()
      cleanupPlaybackStore.setPreviewFrame(null)
      useMediaLibraryStore.getState().setCurrentProject(null)
      useProjectStore.getState().setCurrentProject(null)
      cleanupPlaybackStore.pause()
      clearPreviewAudioCache()
    }
  }, [
    migration.currentSchemaVersion,
    migration.requiresUpgrade,
    project.backgroundColor,
    project.fps,
    project.height,
    project.id,
    project.name,
    project.width,
    projectId,
    router,
  ])

  useEffect(() => {
    syncSidebarLayout(editorLayout)
  }, [editorLayout, syncSidebarLayout])

  // Apply the per-workspace timeline split when switching workspaces:
  // snapshot the outgoing workspace's split, then restore the incoming
  // workspace's saved split (or its preset default on first visit).
  useEffect(() => {
    const previousWorkspace = previousWorkspaceRef.current
    if (previousWorkspace === workspace) return
    previousWorkspaceRef.current = workspace

    // Workspace switches should not carry transient scrub/hover preview
    // frames across surfaces. Color scopes intentionally skip previewFrame
    // samples, so a stale Edit preview frame can make them appear frozen.
    usePlaybackStore.getState().setPreviewFrame(null)

    const timelinePanel = timelinePanelRef.current
    if (!timelinePanel) return

    saveWorkspaceTimelineSize(previousWorkspace, timelinePanel.getSize())

    const targetSize =
      loadWorkspaceTimelineSize(workspace) ??
      EDITOR_WORKSPACE_TIMELINE_SIZE[workspace] ??
      editorLayout.timelineDefaultSize
    timelinePanel.resize(
      Math.min(editorLayout.timelineMaxSize, Math.max(editorLayout.timelineMinSize, targetSize)),
    )
  }, [workspace, editorLayout])

  useEffect(() => {
    const { snapEnabled } = useTimelineSettingsStore.getState()
    if (snapEnabled !== snapEnabledPreference) {
      toggleSnap()
    }
  }, [snapEnabledPreference])

  useEffect(() => {
    if (!isMaskEditingActive) return
    const activeElement = document.activeElement
    if (activeElement instanceof HTMLElement) {
      activeElement.blur()
    }
  }, [isMaskEditingActive])

  // Save timeline to project (with guard against concurrent saves)
  const handleSave = useCallback(async () => {
    // Prevent concurrent saves (e.g., spamming Ctrl+S)
    if (isSavingRef.current) {
      return
    }

    isSavingRef.current = true

    try {
      await saveTimeline(projectId)
      logger.debug('Project saved successfully')
      toast.success(i18n.t('editor.editor.projectSaved'))
    } catch (error) {
      logger.error('Failed to save project:', error)
      toast.error(i18n.t('editor.editor.projectSaveFailed'))
      throw error // Re-throw so callers know save failed
    } finally {
      isSavingRef.current = false
    }
  }, [projectId])

  const handleExport = useCallback(() => {
    // Pause playback when opening export dialog
    usePlaybackStore.getState().pause()
    void preloadExportDialog()
    setExportDialogOpen(true)
  }, [])

  const handleOpenRenderQueue = useCallback(() => {
    void importExportsDialog()
    setRenderQueueOpen(true)
  }, [])

  const handleExportBundle = useCallback(async () => {
    void preloadBundleExportDialog()

    // Show native save picker BEFORE opening the modal dialog to avoid
    // focus-loss conflicts between the native picker and Radix Dialog.
    if (typeof window.showSaveFilePicker === 'function') {
      const safeName = project.name
        .replace(/[<>:"/\\|?*]/g, '_')
        .replace(/\s+/g, '_')
        .substring(0, 100)
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: `${safeName}.freecut.zip`,
          types: [
            {
              description: i18n.t('editor.editor.projectBundle'),
              accept: { 'application/zip': ['.freecut.zip'] },
            },
          ],
        })
        setBundleFileHandle(handle)
      } catch {
        // User cancelled the picker - don't open the dialog
        return
      }
    } else {
      setBundleFileHandle(undefined)
    }

    setBundleExportDialogOpen(true)
  }, [project.name])

  // Enable keyboard shortcuts
  useEditorHotkeys({
    onSave: handleSave,
    onExport: handleExport,
  })

  // Enable transition breakage notifications
  useTransitionBreakageNotifications()

  const timelineDuration = 30
  const isColorWorkspace = workspace === 'color'
  const isMotionWorkspace = workspace === 'motion'
  // Color replaces the default editor shell. Motion deliberately keeps it and
  // swaps the preview/timeline surfaces while retaining the shared sidebars.
  const hidesDefaultSidebars = isColorWorkspace

  const renderMobileTimeline = () => (
    <InteractionLockRegion locked={isMaskEditingActive} className="h-full">
      <ErrorBoundary level="feature">
        {isColorWorkspace ? (
          <Suspense fallback={null}>
            <LazyColorGradingDock />
          </Suspense>
        ) : isMotionWorkspace ? (
          <MotionTimelineDock project={project} />
        ) : (
          <Suspense fallback={null}>
            <LazyTimeline duration={timelineDuration} />
          </Suspense>
        )}
      </ErrorBoundary>
    </InteractionLockRegion>
  )

  const renderMobileSubTools = () => {
    if (!activeMobileSection) return null

    const subTools: ReadonlyArray<{
      id: string
      label: string
      icon: typeof Film
      onClick: () => void
    }> = (() => {
      switch (activeMobileSection) {
        case 'media':
          return [
            {
              id: 'import-media',
              label: '+ Import Media',
              icon: Plus,
              onClick: () => openMobileMediaDrawer('media', 'Import Media'),
            },
            {
              id: 'media-library',
              label: 'Media Library',
              icon: Film,
              onClick: () => openMobileMediaDrawer('media', 'Media Library'),
            },
            {
              id: 'lottie-stock',
              label: 'Lottie / Stock',
              icon: Sticker,
              onClick: () => openMobileMediaDrawer('lottie', 'Lottie / Stock'),
            },
          ]
        case 'edit':
          return [
            { id: 'split', label: 'Split', icon: Scissors, onClick: handleMobileSplit },
            { id: 'delete', label: 'Delete', icon: Trash2, onClick: handleMobileDelete },
            { id: 'duplicate', label: 'Duplicate', icon: Copy, onClick: handleMobileDuplicate },
            {
              id: 'transform-crop',
              label: 'Transform & Crop',
              icon: Crop,
              onClick: () => openMobilePropertiesDrawer('Transform & Crop'),
            },
            {
              id: 'clip-inspector',
              label: 'Clip Inspector',
              icon: SlidersHorizontal,
              onClick: () => openMobilePropertiesDrawer('Clip Inspector'),
            },
          ]
        case 'audio':
          return [
            {
              id: 'kokoro-voice',
              label: 'Kokoro Voice',
              icon: Mic,
              onClick: handleOpenKokoroVoice,
            },
            {
              id: 'audio-mixer',
              label: 'Audio Mixer',
              icon: Volume2,
              onClick: () => openMobilePropertiesDrawer('Audio Mixer'),
            },
            {
              id: 'volume-fade',
              label: 'Volume & Fade',
              icon: SlidersHorizontal,
              onClick: () => openMobilePropertiesDrawer('Volume & Fade'),
            },
          ]
        case 'text':
          return [
            {
              id: 'add-text',
              label: '+ Add Text',
              icon: Plus,
              onClick: handleMobileAddText,
            },
            {
              id: 'text-style',
              label: 'Text Style',
              icon: Type,
              onClick: () => openMobileMediaDrawer('text', 'Text Style'),
            },
            {
              id: 'text-motion',
              label: 'Text Motion',
              icon: Sparkles,
              onClick: handleOpenTextMotion,
            },
          ]
        case 'captions':
          return [
            {
              id: 'auto-captions',
              label: 'Auto Captions',
              icon: Captions,
              onClick: () => openMobileMediaDrawer('transcript', 'Auto Captions'),
            },
            {
              id: 'caption-style',
              label: 'Caption Style',
              icon: Type,
              onClick: () => openMobilePropertiesDrawer('Caption Style'),
            },
            {
              id: 'subtitle-list',
              label: 'Subtitle List',
              icon: SlidersHorizontal,
              onClick: () => openMobileMediaDrawer('transcript', 'Subtitle List'),
            },
          ]
        case 'effects':
          return [
            {
              id: 'transitions',
              label: 'Transitions',
              icon: Blend,
              onClick: () => openMobileMediaDrawer('transitions', 'Transitions'),
            },
            {
              id: 'color-grading',
              label: 'Color Grading',
              icon: Palette,
              onClick: () => openMobileColorDrawer('Color Grading'),
            },
            {
              id: 'keyframes',
              label: 'Keyframes',
              icon: Sparkles,
              onClick: () => openMobilePropertiesDrawer('Keyframes'),
            },
          ]
        case 'ai':
          return [
            {
              id: 'ai-director',
              label: 'AI Director',
              icon: WandSparkles,
              onClick: () => openMobileMediaDrawer('ai', 'AI Director'),
            },
            {
              id: 'beat-sync',
              label: 'Beat Sync',
              icon: Volume2,
              onClick: () => openMobileMediaDrawer('ai', 'Beat Sync'),
            },
            {
              id: 'auto-zoom-shake',
              label: 'Auto Zoom/Shake',
              icon: Sparkles,
              onClick: () => openMobileMediaDrawer('ai', 'Auto Zoom / Shake'),
            },
          ]
        case 'canvas':
          return [
            {
              id: 'ratio-9-16',
              label: '9:16 Vertical',
              icon: Smartphone,
              onClick: () => void handleSetCanvasRatio('9:16'),
            },
            {
              id: 'ratio-16-9',
              label: '16:9 Horizontal',
              icon: Monitor,
              onClick: () => void handleSetCanvasRatio('16:9'),
            },
            {
              id: 'background-ratio',
              label: 'Background & Ratio',
              icon: Square,
              onClick: handleOpenCanvasProperties,
            },
          ]
      }
    })()

    return (
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden px-3 py-1.5 bg-zinc-900 border-t border-zinc-800/80">
        <button
          type="button"
          onClick={() => setActiveMobileSection(null)}
          className="sticky left-0 z-10 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 active:scale-95 transition-all"
          aria-label="Collapse sub-tools"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>

        {subTools.map((tool) => {
          const Icon = tool.icon
          return (
            <button
              key={tool.id}
              type="button"
              onClick={tool.onClick}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/80 px-3 text-[11px] font-medium text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800 active:scale-95 transition-all whitespace-nowrap"
            >
              <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <span>{tool.label}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div
      className="h-screen h-[100dvh] bg-background flex flex-col overflow-hidden"
      style={editorLayoutCssVars as import('react').CSSProperties}
      role="application"
      aria-label={t('editor.editor.appLabel')}
    >
      <AutoSaveController onSave={handleSave} />
      <TimelineShortcutsController />

      {/* Top Toolbar */}
      <InteractionLockRegion locked={isMaskEditingActive}>
        <Toolbar
          projectId={projectId}
          project={project}
          onSave={handleSave}
          onExport={handleExport}
          onExportBundle={handleExportBundle}
          onOpenRenderQueue={handleOpenRenderQueue}
          renderQueueCount={renderQueueActiveCount}
        />
      </InteractionLockRegion>

      {/* Main Layout */}
      {isMobileViewport ? (
        /* Mobile Layout (< 1024px) — clean full-width Preview + Timeline + Two-Level CapCut Dock */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
          {/* Video Preview Canvas (full width, flexible height) */}
          <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden border-b border-border">
            <ErrorBoundary level="feature">
              {isMotionWorkspace ? (
                <MotionPreviewArea project={project} />
              ) : (
                <PreviewArea project={project} />
              )}
            </ErrorBoundary>
          </div>

          {/* Full-width Timeline (AudioMeterPanel hidden on mobile) */}
          <div
            className={`${
              isPortraitViewport ? 'h-[35dvh]' : 'h-[40dvh]'
            } w-full shrink-0 flex flex-col overflow-hidden`}
          >
            {renderMobileTimeline()}
          </div>

          {/* Fixed CapCut-Style Two-Level Horizontally Scrollable Bottom Dock */}
          <InteractionLockRegion locked={isMaskEditingActive} className="shrink-0">
            <nav
              aria-label="Editor tools"
              className="pb-[max(env(safe-area-inset-bottom),10px)] bg-zinc-950 border-t border-zinc-800"
            >
              {/* Level 2 — Horizontally Scrollable Sub-Tools */}
              {renderMobileSubTools()}

              {/* Level 1 — Horizontally Scrollable Sections */}
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden px-3 py-2">
                {MOBILE_DOCK_SECTIONS.map((section) => {
                  const Icon = section.icon
                  const isActive = activeMobileSection === section.id
                  return (
                    <button
                      key={section.id}
                      type="button"
                      onClick={() => handleSelectMobileSection(section.id)}
                      className={`inline-flex shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-primary/20 text-primary'
                          : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="leading-none">{section.label}</span>
                    </button>
                  )
                })}
              </div>
            </nav>
          </InteractionLockRegion>

          {/* Mobile Tool Drawer (Portrait: slide-up 52dvh; Landscape: right sheet) */}
          {mobileDrawer !== null && (
            <div
              role="dialog"
              aria-label={mobileDrawer.title}
              className={
                isPortraitViewport
                  ? 'fixed inset-x-0 bottom-0 z-40 h-[52dvh] max-h-[54dvh] flex flex-col bg-zinc-950 border-t border-zinc-700 rounded-t-2xl shadow-2xl overflow-hidden pb-[max(env(safe-area-inset-bottom),10px)] animate-in slide-in-from-bottom duration-200'
                  : 'fixed top-14 right-0 bottom-0 w-[46vw] max-w-[400px] z-40 flex flex-col bg-zinc-950 border-l border-zinc-700 shadow-2xl overflow-hidden pb-[max(env(safe-area-inset-bottom),10px)] animate-in slide-in-from-right duration-200'
              }
            >
              <div className="sticky top-0 z-10 flex items-center justify-between px-3 py-2 border-b border-zinc-800 bg-zinc-950 shrink-0">
                <span className="text-xs font-semibold uppercase tracking-wide text-zinc-100 truncate">
                  {mobileDrawer.title}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileDrawer(null)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-800 shrink-0"
                  aria-label="Close panel"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Close</span>
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto">
                {mobileDrawer.kind === 'properties' ? (
                  <ErrorBoundary level="feature">
                    <div className="h-full w-full overflow-hidden [&>div:first-child]:!w-full [&>div:first-child>div:first-child]:!w-full [&>div:first-child>div.cursor-col-resize]:hidden">
                      <PropertiesSidebar />
                    </div>
                  </ErrorBoundary>
                ) : mobileDrawer.kind === 'color' ? (
                  <ErrorBoundary level="feature">
                    <div className="h-full min-h-[260px] w-full">
                      <Suspense fallback={null}>
                        <LazyColorGradingDock />
                      </Suspense>
                    </div>
                  </ErrorBoundary>
                ) : (
                  <ErrorBoundary level="feature">
                    <div className="h-full w-full overflow-hidden [&>div]:w-full [&>div]:min-w-0 [&>div>div:last-child]:flex-1 [&>div>div:last-child]:min-w-0 [&>div>div:last-child]:!w-auto [&>div>div:last-child>div:first-child]:!w-full [&>div>div:last-child>[data-resize-handle]]:hidden">
                      <MediaSidebar />
                    </div>
                  </ErrorBoundary>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Desktop 3-column Layout (>= 1024px) */
        <div className="flex-1 flex overflow-hidden">
          {/* Left Sidebar - Media Library (full column mode) */}
          {mediaFullColumn && !hidesDefaultSidebars && (
            <InteractionLockRegion locked={isMaskEditingActive}>
              <ErrorBoundary level="feature">
                <MediaSidebar />
              </ErrorBoundary>
            </InteractionLockRegion>
          )}

          {/* Right side: Preview/Properties + Timeline */}
          {isColorWorkspace ? (
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <ErrorBoundary level="feature">
                  <PreviewArea project={project} />
                </ErrorBoundary>
              </div>
              <Suspense fallback={null}>
                <LazyColorTimelineNavigator />
              </Suspense>
              <InteractionLockRegion
                locked={isMaskEditingActive}
                className="h-[37%] min-h-[288px] max-h-[39vh] shrink-0"
              >
                <ErrorBoundary level="feature">
                  <Suspense fallback={null}>
                    <LazyColorGradingDock />
                  </Suspense>
                </ErrorBoundary>
              </InteractionLockRegion>
            </div>
          ) : (
            <ResizablePanelGroup
              direction="vertical"
              className="flex-1 min-w-0"
              autoSaveId="editor:timeline-layout"
            >
              {/* Top - Preview + Properties (inline mode) */}
              <ResizablePanel
                defaultSize={100 - editorLayout.timelineDefaultSize}
                minSize={100 - editorLayout.timelineMaxSize}
                maxSize={100 - editorLayout.timelineMinSize}
              >
                <div className="h-full flex overflow-hidden relative">
                  {/* Left Sidebar - Media Library (inline with preview) */}
                  {!mediaFullColumn && (
                    <InteractionLockRegion locked={isMaskEditingActive}>
                      <ErrorBoundary level="feature">
                        <MediaSidebar />
                      </ErrorBoundary>
                    </InteractionLockRegion>
                  )}

                  {/* Center - Preview */}
                  <ErrorBoundary level="feature">
                    {isMotionWorkspace ? (
                      <MotionPreviewArea project={project} />
                    ) : (
                      <PreviewArea project={project} />
                    )}
                  </ErrorBoundary>

                  {/* Right Sidebar - Properties (inline with preview) */}
                  {!propertiesFullColumn && (
                    <InteractionLockRegion locked={isMaskEditingActive}>
                      <ErrorBoundary level="feature">
                        <PropertiesSidebar />
                      </ErrorBoundary>
                    </InteractionLockRegion>
                  )}
                </div>
              </ResizablePanel>

              <ResizableHandle
                withHandle
                className={isMaskEditingActive ? 'pointer-events-none opacity-60' : undefined}
              />

              {/* Bottom - Timeline */}
              <ResizablePanel
                ref={timelinePanelRef}
                defaultSize={editorLayout.timelineDefaultSize}
                minSize={editorLayout.timelineMinSize}
                maxSize={editorLayout.timelineMaxSize}
              >
                <InteractionLockRegion locked={isMaskEditingActive} className="h-full">
                  <ErrorBoundary level="feature">
                    <div className="h-full flex overflow-hidden">
                      <div className="min-w-0 flex-1">
                        {isMotionWorkspace ? (
                          <MotionTimelineDock project={project} />
                        ) : (
                          <Suspense fallback={null}>
                            <LazyTimeline duration={timelineDuration} />
                          </Suspense>
                        )}
                      </div>
                      <AudioMeterPanel />
                    </div>
                  </ErrorBoundary>
                </InteractionLockRegion>
              </ResizablePanel>
            </ResizablePanelGroup>
          )}

          {/* Right Sidebar - Properties (full column mode) */}
          {propertiesFullColumn && !hidesDefaultSidebars && (
            <InteractionLockRegion locked={isMaskEditingActive}>
              <ErrorBoundary level="feature">
                <PropertiesSidebar />
              </ErrorBoundary>
            </InteractionLockRegion>
          )}
        </div>
      )}

      <Suspense fallback={null}>
        {/* Export Dialog */}
        {exportDialogOpen && (
          <LazyExportDialog
            open={exportDialogOpen}
            onClose={() => setExportDialogOpen(false)}
            onOpenRenderQueue={handleOpenRenderQueue}
          />
        )}

        {/* Exports + render queue dialog */}
        {renderQueueOpen && (
          <LazyExportsDialog
            open={renderQueueOpen}
            onClose={() => setRenderQueueOpen(false)}
            projectId={projectId}
          />
        )}

        {/* Bundle Export Dialog */}
        {bundleExportDialogOpen && (
          <LazyBundleExportDialog
            open={bundleExportDialogOpen}
            onClose={() => {
              setBundleExportDialogOpen(false)
              setBundleFileHandle(undefined)
            }}
            projectId={projectId}
            onBeforeExport={handleSave}
            fileHandle={bundleFileHandle}
          />
        )}
      </Suspense>

      {/* Restores/persists the per-project queue, and drains it serially. */}
      <RenderQueuePersistence projectId={projectId} />
      <RenderQueueRunner />

      <EditorDialogHost projectId={projectId} />
      <TimelineDialogHost />

      {/* Single global cursor-readout for IO (in/out) drags across all surfaces. */}
      <IoDragReadout />
    </div>
  )
})
