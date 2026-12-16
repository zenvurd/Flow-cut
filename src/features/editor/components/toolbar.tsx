import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  BookOpen,
  Bug,
  ChevronDown,
  Download,
  FolderArchive,
  Github,
  Keyboard,
  ListVideo,
  Save,
  Settings,
  Sparkles,
  Video,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DiscordIcon } from '@/components/brand/discord-icon'
import { DISCORD_INVITE_URL } from '@/config/community'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { LocalInferenceStatusPill } from './local-inference-status-pill'
import { ProjectDebugPanel } from './project-debug-panel'
import { SettingsDialog } from './settings-dialog'
import { ShortcutsDialog } from './shortcuts-dialog'
import { UnsavedChangesDialog } from './unsaved-changes-dialog'
import { WorkspaceSwitcher } from './workspace-switcher'
import { WhatsNewDialog } from './whats-new-dialog'
import { hasUnseenChangelog } from './whats-new-seen'
import { EDITOR_LAYOUT_CSS_VALUES } from '@/config/editor-layout'
import { cn } from '@/shared/ui/cn'
import { LanguageSwitcher } from '@/shared/ui/language-switcher'
import { useDebugStore } from '@/features/editor/stores/debug-store'
import { useItemsStore, useTimelineSettingsStore } from '@/features/editor/deps/timeline-store'
import { useMediaLibraryStore } from '@/features/editor/deps/media-library'
import { useProjectStore } from '@/features/editor/deps/projects'

const SAVE_ANIMATION_MIN_MS = 1800

const SaveDirtyIndicator = memo(function SaveDirtyIndicator() {
  const isDirty = useTimelineSettingsStore((state) => state.isDirty)
  return isDirty ? (
    <span className="absolute -right-1 -top-1 h-2 w-2 animate-pulse rounded-full bg-orange-500" />
  ) : null
})

function formatProjectDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = Math.round(seconds % 60)
  return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`
}

interface ToolbarProps {
  projectId: string
  project: {
    id: string
    name: string
    width: number
    height: number
    fps: number
  }
  onSave?: () => Promise<void>
  onExport?: () => void
  onExportBundle?: () => void
  onOpenRenderQueue?: () => void
  /** Number of queued + rendering jobs, shown as a badge on the queue button. */
  renderQueueCount?: number
}

export const Toolbar = memo(function Toolbar({
  projectId,
  project,
  onSave,
  onExport,
  onExportBundle,
  onOpenRenderQueue,
  renderQueueCount = 0,
}: ToolbarProps) {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false)
  const [showShortcutsDialog, setShowShortcutsDialog] = useState(false)
  const [showSettingsDialog, setShowSettingsDialog] = useState(false)
  const [showWhatsNewDialog, setShowWhatsNewDialog] = useState(false)
  const [hasUnseenWhatsNew, setHasUnseenWhatsNew] = useState(false)
  const [isSaveAnimating, setIsSaveAnimating] = useState(false)
  const [saveAnimationKey, setSaveAnimationKey] = useState(0)
  const saveAnimationTimeoutRef = useRef<number | undefined>(undefined)
  const itemCount = useItemsStore((state) => state.items.length)
  const maxItemEndFrame = useItemsStore((state) => state.maxItemEndFrame)
  const mediaDependencyIds = useItemsStore((state) => state.mediaDependencyIds)
  const brokenMediaIds = useMediaLibraryStore((state) => state.brokenMediaIds)
  const liveWidth = useProjectStore((state) => state.currentProject?.metadata.width) ?? project.width
  const liveHeight =
    useProjectStore((state) => state.currentProject?.metadata.height) ?? project.height
  const isPortraitCanvas = liveHeight >= liveWidth

  const projectSummary = useMemo(
    () => {
      const projectMediaIds = new Set(mediaDependencyIds)
      return {
        durationSeconds: project.fps > 0 ? maxItemEndFrame / project.fps : 0,
        clipCount: itemCount,
        mediaCount: mediaDependencyIds.length,
        brokenMediaCount: brokenMediaIds.filter((mediaId) => projectMediaIds.has(mediaId)).length,
      }
    },
    [brokenMediaIds, itemCount, maxItemEndFrame, mediaDependencyIds, project.fps],
  )

  useEffect(() => {
    setHasUnseenWhatsNew(hasUnseenChangelog())
  }, [])

  useEffect(() => {
    return () => {
      if (saveAnimationTimeoutRef.current !== undefined) {
        window.clearTimeout(saveAnimationTimeoutRef.current)
      }
    }
  }, [])

  const openWhatsNew = () => {
    setHasUnseenWhatsNew(false)
    setShowWhatsNewDialog(true)
  }

  const handleBackClick = () => {
    if (useTimelineSettingsStore.getState().isDirty) {
      setShowUnsavedDialog(true)
    } else {
      navigate({ to: '/projects' })
    }
  }

  const handleToggleCanvasOrientation = useCallback(async () => {
    const storeState = useProjectStore.getState()
    const current = storeState.currentProject
    const currentWidth = current?.metadata.width ?? project.width
    const currentHeight = current?.metadata.height ?? project.height
    const nextWidth = currentHeight
    const nextHeight = currentWidth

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
  }, [project.height, project.width, projectId])

  const handleSave = async () => {
    const startedAt = performance.now()
    const finishSaveAnimation = () => {
      const remainingMs = Math.max(0, SAVE_ANIMATION_MIN_MS - (performance.now() - startedAt))

      saveAnimationTimeoutRef.current = window.setTimeout(() => {
        setIsSaveAnimating(false)
        saveAnimationTimeoutRef.current = undefined
      }, remainingMs)
    }

    if (saveAnimationTimeoutRef.current !== undefined) {
      window.clearTimeout(saveAnimationTimeoutRef.current)
    }

    setSaveAnimationKey((key) => key + 1)
    setIsSaveAnimating(true)

    if (onSave) {
      try {
        await onSave()
      } finally {
        finishSaveAnimation()
      }
    } else {
      finishSaveAnimation()
    }
  }

  return (
    <div
      className="panel-header flex flex-shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border px-2.5 sm:px-3 pt-[max(env(safe-area-inset-top),28px)] pb-1.5 lg:py-0"
      style={{ minHeight: EDITOR_LAYOUT_CSS_VALUES.toolbarHeight }}
      role="toolbar"
      aria-label={t('toolbar.ariaLabel')}
    >
      {/* Left: Back + Mobile Orientation Toggle (and Desktop Project Specs) */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={handleBackClick}
          data-tooltip={t('toolbar.backToProjects')}
          data-tooltip-side="right"
          aria-label={t('toolbar.backToProjectsAria')}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>

        <span className="text-xs font-bold tracking-tight text-foreground lg:hidden">
          Flow Cut
        </span>

        <button
          type="button"
          onClick={() => void handleToggleCanvasOrientation()}
          className="inline-flex lg:hidden h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-[11px] font-medium text-foreground hover:bg-secondary active:scale-95 transition-all shrink-0"
          aria-label={`Switch canvas orientation (currently ${isPortraitCanvas ? '9:16' : '16:9'})`}
        >
          <span
            className={cn(
              'inline-block rounded-[2px] border border-current',
              isPortraitCanvas ? 'h-3 w-2' : 'h-2 w-3',
            )}
            aria-hidden="true"
          />
          <span>{isPortraitCanvas ? '9:16' : '16:9'}</span>
        </button>

        <UnsavedChangesDialog
          open={showUnsavedDialog}
          onOpenChange={setShowUnsavedDialog}
          onSave={handleSave}
          projectName={project?.name}
        />

        <Separator orientation="vertical" className="hidden lg:block h-5" />

        <div className="hidden lg:flex flex-col -space-y-0.5">
          <h1 className="text-sm font-medium leading-none">
            {project?.name || t('common.untitledProject')}
          </h1>
          <span className="font-mono text-[11px] text-muted-foreground">
            {t('toolbar.specsDetailed', {
              width: liveWidth,
              height: liveHeight,
              fps: project?.fps,
              duration: formatProjectDuration(projectSummary.durationSeconds),
              clips: projectSummary.clipCount,
              media: projectSummary.mediaCount,
              missing: projectSummary.brokenMediaCount,
            })}
          </span>
        </div>
      </div>

      {/* Center: Mode switcher (landscape on mobile, always on desktop) */}
      <div className="hidden landscape:flex lg:flex flex-1 items-center justify-center min-w-0">
        <WorkspaceSwitcher />
      </div>

      <div className="hidden lg:flex items-center">
        <LocalInferenceStatusPill />
      </div>

      <ShortcutsDialog open={showShortcutsDialog} onOpenChange={setShowShortcutsDialog} />

      <SettingsDialog open={showSettingsDialog} onOpenChange={setShowSettingsDialog} />

      <WhatsNewDialog open={showWhatsNewDialog} onOpenChange={setShowWhatsNewDialog} />

      {/* Right: Desktop utility controls + Save + Export */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="hidden lg:flex items-center gap-1.5">
          {import.meta.env.DEV && import.meta.env.VITE_SHOW_DEBUG_PANEL !== 'false' && (
            <DebugPopover projectId={projectId} />
          )}

          {/* Socials */}
          <Button variant="outline" size="icon" className="h-7 w-7" asChild>
            <a
              href="https://github.com/walterlow/freecut"
              target="_blank"
              rel="noopener noreferrer"
              data-tooltip={t('toolbar.viewOnGitHub')}
              data-tooltip-side="bottom"
              aria-label={t('toolbar.viewOnGitHub')}
            >
              <Github className="h-4 w-4" />
            </a>
          </Button>
          <Button variant="outline" size="icon" className="h-7 w-7" asChild>
            <a
              href={DISCORD_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-tooltip={t('toolbar.joinDiscord')}
              data-tooltip-side="bottom"
              aria-label={t('toolbar.joinDiscord')}
            >
              <DiscordIcon className="h-4 w-4" />
            </a>
          </Button>

          <Separator orientation="vertical" className="h-5" />

          {/* Utility */}
          <Button variant="outline" size="icon" className="h-7 w-7" asChild>
            <a
              href="/docs"
              target="_blank"
              rel="noopener noreferrer"
              data-tooltip="User Guide"
              data-tooltip-side="bottom"
              aria-label="User Guide"
            >
              <BookOpen className="h-4 w-4" />
            </a>
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7 relative"
            onClick={openWhatsNew}
            data-tooltip={t('toolbar.whatsNew')}
            data-tooltip-side="bottom"
            aria-label={t('toolbar.whatsNewAria')}
          >
            <Sparkles className="h-4 w-4" />
            {hasUnseenWhatsNew && (
              <span
                className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary"
                aria-hidden="true"
              />
            )}
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7"
            onClick={() => setShowSettingsDialog(true)}
            data-tooltip={t('toolbar.settings')}
            data-tooltip-side="bottom"
            aria-label={t('toolbar.settings')}
          >
            <Settings className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7"
            onClick={() => setShowShortcutsDialog(true)}
            data-tooltip={t('toolbar.keyboardShortcuts')}
            data-tooltip-side="bottom"
            aria-label={t('toolbar.keyboardShortcutsAria')}
          >
            <Keyboard className="h-4 w-4" />
          </Button>
          <LanguageSwitcher size="sm" align="end" side="bottom" />

          <Separator orientation="vertical" className="h-5" />
        </div>

        {/* Save */}
        <Button
          variant="outline"
          size="sm"
          className="h-8 w-8 p-0 lg:w-auto lg:px-3 gap-1.5 shrink-0"
          onClick={handleSave}
          aria-label={t('toolbar.saveAria')}
        >
          <div className="relative">
            {isSaveAnimating ? (
              <SaveAnimationIcon key={saveAnimationKey} className="h-5 w-5" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            <SaveDirtyIndicator />
          </div>
          <span className="hidden lg:inline">{t('toolbar.save')}</span>
        </Button>

        {onOpenRenderQueue && (
          <Button
            variant="outline"
            size="icon"
            className="hidden lg:inline-flex h-7 w-7 relative"
            onClick={onOpenRenderQueue}
            data-tooltip={t('toolbar.renderQueue')}
            data-tooltip-side="bottom"
            aria-label={t('toolbar.renderQueueAria')}
          >
            <ListVideo className="h-4 w-4" />
            {renderQueueCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground">
                {renderQueueCount}
              </span>
            )}
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              className="h-8 gap-1.5 bg-orange-500 hover:bg-orange-600 text-white border-orange-500 shadow-sm shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>{t('toolbar.export')}</span>
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onExport} className="gap-2">
              <Video className="h-4 w-4" />
              {t('toolbar.exportVideo')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onExportBundle} className="gap-2">
              <FolderArchive className="h-4 w-4" />
              {t('toolbar.downloadProjectZip')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
})

function SaveAnimationIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      version="1.1"
      id="L6"
      xmlns="http://www.w3.org/2000/svg"
      x="0px"
      y="0px"
      viewBox="12 12 76 76"
      enableBackground="new 12 12 76 76"
      xmlSpace="preserve"
      aria-hidden="true"
    >
      <rect fill="none" stroke="currentColor" strokeWidth="4" x="25" y="25" width="50" height="50">
        <animateTransform
          attributeName="transform"
          dur="0.5s"
          from="0 50 50"
          to="180 50 50"
          type="rotate"
          id="strokeBox"
          attributeType="XML"
          begin="rectBox.end"
        />
      </rect>
      <rect x="27" y="27" fill="currentColor" width="46" height="50">
        <animate
          attributeName="height"
          dur="1.3s"
          attributeType="XML"
          from="50"
          to="0"
          id="rectBox"
          fill="freeze"
          begin="0s;strokeBox.end"
        />
      </rect>
    </svg>
  )
}

function DebugPopover({ projectId }: { projectId: string }) {
  const { t } = useTranslation()
  const debugPanelOpen = useDebugStore((s) => s.debugPanelOpen)
  const setDebugPanelOpen = useDebugStore((s) => s.setDebugPanelOpen)

  return (
    <Popover open={debugPanelOpen} onOpenChange={setDebugPanelOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-7 w-7',
            debugPanelOpen && 'bg-amber-500/20 border-amber-500/50 text-amber-400',
          )}
          data-tooltip={debugPanelOpen ? undefined : t('toolbar.debugPanel')}
          data-tooltip-side="bottom"
          aria-label={t('toolbar.debugPanelAria')}
        >
          <Bug className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-64 p-0 bg-zinc-900 border-zinc-700 text-zinc-100"
      >
        <ProjectDebugPanel projectId={projectId} />
      </PopoverContent>
    </Popover>
  )
}
