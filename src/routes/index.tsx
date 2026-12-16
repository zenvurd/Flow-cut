import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Plus,
  Upload,
  Settings,
  Sparkles,
  Mic,
  Captions,
  Music,
  FolderOpen,
  File,
  Cpu,
  HardDrive,
  CheckCircle2,
  Clapperboard,
} from 'lucide-react'
import { createLogger } from '@/shared/logging/logger'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { clearPendingMediaRequests } from '@/features/media-library/utils/media-resolver-requests'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { ProjectList } from '@/features/projects/components/project-list'
import { EditProjectForm } from '@/features/projects/components/project-form'
import { useProjectActions } from '@/features/projects/hooks/use-project-actions'
import {
  useProjects,
  useProjectsLoading,
  useProjectsError,
} from '@/features/projects/hooks/use-project-selectors'
import type { Project } from '@/types/project'
import type { ProjectFormData } from '@/features/projects/utils/validation'
import type { ImportProgress } from '@/features/project-bundle/types/bundle'
import { BUNDLE_EXTENSION } from '@/features/project-bundle/types/bundle'
import { LegacyMigrationBanner } from '@/features/projects/components/legacy-migration-banner'
import { LegacyMigrationErrors } from '@/features/projects/components/legacy-migration-errors'
import { TrashSection } from '@/features/projects/components/trash-section'
import { WorkspaceIndicator } from '@/features/workspace-gate'
import { LanguageSwitcher } from '@/shared/ui/language-switcher'
import { isFileSystemAccessSupported } from '@/infrastructure/storage/handles-db'
import { getWorkspaceRoot } from '@/infrastructure/storage/workspace-fs/root'

const logger = createLogger('FlowCutHome')
const PROJECTS_FOLDER_NAME = 'FreeCutProjects'

type NewProjectAspectRatio = '9:16' | '16:9'

const ASPECT_RATIO_PRESETS: Record<
  NewProjectAspectRatio,
  { label: string; width: number; height: number }
> = {
  '9:16': { label: '9:16 (1080×1920)', width: 1080, height: 1920 },
  '16:9': { label: '16:9 (1920×1080)', width: 1920, height: 1080 },
}

const QUICK_TOOLS = [
  {
    id: 'ai-director',
    label: 'AI Director',
    defaultProjectName: 'AI Director',
    icon: Sparkles,
    accentClass: 'bg-violet-500/15 text-violet-400 border-violet-500/25',
  },
  {
    id: 'kokoro-voice',
    label: 'Kokoro Voice',
    defaultProjectName: 'Kokoro Voice',
    icon: Mic,
    accentClass: 'bg-sky-500/15 text-sky-400 border-sky-500/25',
  },
  {
    id: 'auto-captions',
    label: 'Auto Captions',
    defaultProjectName: 'Auto Captions',
    icon: Captions,
    accentClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  },
  {
    id: 'beat-sync',
    label: 'Beat Sync',
    defaultProjectName: 'Beat Sync',
    icon: Music,
    accentClass: 'bg-amber-500/15 text-amber-400 border-amber-500/25',
  },
] as const

export const Route = createFileRoute('/')({
  beforeLoad: async () => {
    blobUrlManager.releaseAll()
    clearPendingMediaRequests()
    const { useProjectStore } = await import('@/features/projects/stores/project-store')
    await useProjectStore.getState().loadProjects()
  },
  component: FlowCutHomePage,
})

function FlowCutHomePage() {
  const navigate = useNavigate()
  const { t } = useTranslation()

  const isLoading = useProjectsLoading()
  const projects = useProjects()
  const error = useProjectsError()
  const { loadProjects, createProject, updateProject } = useProjectActions()

  const [aspectRatio, setAspectRatio] = useState<NewProjectAspectRatio>('9:16')
  const [isCreating, setIsCreating] = useState(false)
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false)

  // Import state
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [projectNameFromFile, setProjectNameFromFile] = useState<string | null>(null)
  const [destinationDir, setDestinationDir] = useState<FileSystemDirectoryHandle | null>(null)
  const [destinationName, setDestinationName] = useState<string | null>(null)
  const [useProjectsFolder, setUseProjectsFolder] = useState(true)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [isImporting, setIsImporting] = useState(false)

  const showInitialLoadingSpinner = isLoading && projects.length === 0
  const selectedPreset = ASPECT_RATIO_PRESETS[aspectRatio]

  useEffect(() => {
    void loadProjects()
  }, [loadProjects])

  const handleCreateAndOpen = async (baseName: string) => {
    if (isCreating) return
    setIsCreating(true)
    try {
      const nextIndex = projects.length + 1
      const name = baseName === 'New video' ? `New video ${nextIndex}` : `${baseName} ${nextIndex}`
      const created = await createProject({
        name,
        description: '',
        width: selectedPreset.width,
        height: selectedPreset.height,
        fps: 30,
      })
      if (created?.id) {
        await navigate({ to: '/editor/$projectId', params: { projectId: created.id } })
      }
    } catch (err) {
      logger.error('Failed to create project:', err)
      toast.error(t('projects.toasts.createFailed', 'Failed to create project'), {
        description: t('projects.tryAgain', 'Please try again.'),
      })
    } finally {
      setIsCreating(false)
    }
  }

  const extractProjectName = (fileName: string): string => {
    let name = fileName.replace(/\.(zip|fcproj|json)$/i, '')
    name = name.replace(/\s*\(\d+\)$/, '')
    name = name.replace(/\.freecut$/i, '')
    return name || 'Imported Project'
  }

  const isValidBundleFile = (fileName: string): boolean => {
    return /\.freecut(\s*\(\d+\))?\.zip$/i.test(fileName) || /\.zip$/i.test(fileName)
  }

  const isJsonProjectFile = (fileName: string): boolean => {
    return /\.(fcproj|json)$/i.test(fileName)
  }

  const handleImportClick = () => {
    fileInputRef.current?.click()
  }

  const handleJsonOrFcprojImport = async (file: File) => {
    setIsImporting(true)
    setImportDialogOpen(true)
    setImportError(null)
    setImportProgress({ percent: 30, stage: 'validating' })

    try {
      const rawText = await file.text()
      const parsed = JSON.parse(rawText) as {
        name?: unknown
        description?: unknown
        width?: unknown
        height?: unknown
        fps?: unknown
        metadata?: { width?: unknown; height?: unknown; fps?: unknown }
      }

      const rawWidth = Number(parsed.metadata?.width ?? parsed.width)
      const rawHeight = Number(parsed.metadata?.height ?? parsed.height)
      const rawFps = Number(parsed.metadata?.fps ?? parsed.fps)

      const projectData: ProjectFormData = {
        name:
          typeof parsed.name === 'string' && parsed.name.trim()
            ? parsed.name.trim()
            : extractProjectName(file.name),
        description: typeof parsed.description === 'string' ? parsed.description : '',
        width: Number.isFinite(rawWidth) && rawWidth >= 320 ? rawWidth : 1080,
        height: Number.isFinite(rawHeight) && rawHeight >= 240 ? rawHeight : 1920,
        fps: Number.isFinite(rawFps) && rawFps >= 1 ? rawFps : 30,
      }

      setImportProgress({ percent: 75, stage: 'linking' })
      const created = await createProject(projectData)
      await loadProjects()
      setImportProgress({ percent: 100, stage: 'complete' })
      setImportDialogOpen(false)
      setIsImporting(false)
      setImportProgress(null)

      if (created?.id) {
        toast.success(`Imported "${projectData.name}"`)
        await navigate({ to: '/editor/$projectId', params: { projectId: created.id } })
      }
    } catch (err) {
      logger.error('Failed to import .fcproj / .json file:', err)
      setImportError(err instanceof Error ? err.message : 'Invalid .fcproj or .json project file.')
      setImportProgress(null)
      setIsImporting(false)
    }
  }

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    event.target.value = ''

    if (isJsonProjectFile(file.name)) {
      void handleJsonOrFcprojImport(file)
      return
    }

    if (!isValidBundleFile(file.name)) {
      setImportError(
        t('projects.import.invalidFile', {
          extension: `${BUNDLE_EXTENSION}, .fcproj, or .json`,
        }),
      )
      setImportDialogOpen(true)
      return
    }

    setPendingImportFile(file)
    setProjectNameFromFile(extractProjectName(file.name))
    const workspace = isFileSystemAccessSupported() ? null : getWorkspaceRoot()
    setDestinationDir(workspace)
    setDestinationName(workspace ? workspace.name || 'Flow Cut storage' : null)
    setImportError(null)
    setImportProgress(null)
    setIsImporting(false)
    setImportDialogOpen(true)
  }

  const handleSelectDestination = async () => {
    if (!isFileSystemAccessSupported()) {
      const workspace = getWorkspaceRoot()
      if (workspace) {
        setDestinationDir(workspace)
        setDestinationName(workspace.name || 'Flow Cut storage')
      }
      return
    }

    try {
      const dirHandle = await window.showDirectoryPicker({
        id: 'freecut-import',
        mode: 'readwrite',
        startIn: 'documents',
      })
      setDestinationDir(dirHandle)
      setDestinationName(dirHandle.name)
      setImportError(null)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return
      }
      if (
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'SecurityError')
      ) {
        setImportError(t('projects.import.cannotSelectSystemFolders'))
        return
      }
      logger.error('Failed to select directory:', err)
      setImportError(t('projects.import.selectDestinationFailed'))
    }
  }

  const handleStartImport = async () => {
    if (!pendingImportFile || !destinationDir) return

    setIsImporting(true)
    setImportProgress({ percent: 0, stage: 'validating' })

    try {
      let finalDestination = destinationDir
      if (useProjectsFolder) {
        try {
          finalDestination = await destinationDir.getDirectoryHandle(PROJECTS_FOLDER_NAME, {
            create: true,
          })
        } catch (err) {
          logger.error('Failed to create FreeCutProjects folder:', err)
          throw new Error(t('projects.import.createFolderFailed', { folder: PROJECTS_FOLDER_NAME }))
        }
      }

      const { importProjectBundle } =
        await import('@/features/project-bundle/services/bundle-import-service')

      const result = await importProjectBundle(
        pendingImportFile,
        finalDestination,
        {},
        (progress) => {
          setImportProgress(progress)
        },
      )

      await loadProjects()
      handleCloseImportDialog()
      await navigate({ to: '/editor/$projectId', params: { projectId: result.project.id } })
    } catch (err) {
      logger.error('Import failed:', err)
      setImportError(err instanceof Error ? err.message : t('projects.import.importFailed'))
      setImportProgress(null)
      setIsImporting(false)
    }
  }

  const handleCloseImportDialog = () => {
    if (isImporting) return
    setImportDialogOpen(false)
    setPendingImportFile(null)
    setProjectNameFromFile(null)
    setDestinationDir(null)
    setDestinationName(null)
    setImportError(null)
    setImportProgress(null)
    setIsImporting(false)
  }

  const getFullDestinationPath = (): string => {
    if (!destinationName) return ''
    const parts = [destinationName]
    if (useProjectsFolder) parts.push(PROJECTS_FOLDER_NAME)
    if (projectNameFromFile) parts.push(projectNameFromFile)
    return parts.join('/')
  }

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  const handleEditProject = (project: Project) => {
    setEditingProject(project)
  }

  const handleEditSubmit = async (data: ProjectFormData) => {
    if (!editingProject) return

    setIsSubmitting(true)
    try {
      await updateProject(editingProject.id, data)
      setEditingProject(null)
    } catch (err) {
      logger.error('Failed to update project:', err)
      toast.error(t('projects.toasts.updateFailed'), { description: t('projects.tryAgain') })
    } finally {
      setIsSubmitting(false)
    }
  }

  const workspaceRoot = getWorkspaceRoot()
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator

  return (
    <>
      <div className="min-h-screen bg-background text-foreground pb-12">
        {/* Top Header */}
        <header
          className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-md pt-[max(env(safe-area-inset-top),28px)]"
          data-no-marquee
        >
          <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
                <Clapperboard className="h-5 w-5" />
              </div>
              <span className="text-lg font-bold tracking-tight truncate">Flow Cut</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 rounded-xl"
                onClick={handleImportClick}
              >
                <Upload className="h-4 w-4" />
                <span className="hidden xs:inline sm:inline">Import Project</span>
                <span className="xs:hidden sm:hidden">Import</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 rounded-xl"
                onClick={() => setSettingsDialogOpen(true)}
                aria-label="Settings and AI Status"
              >
                <Settings className="h-4 w-4" />
                <span className="hidden sm:inline">Settings / AI Status</span>
              </Button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".fcproj,.json,.zip"
              onChange={handleFileSelect}
              className="hidden"
            />
          </div>
        </header>

        <main className="max-w-5xl mx-auto px-4 pt-5 pb-[max(env(safe-area-inset-bottom),12px)] space-y-6">
          {/* Primary Hero Action Row */}
          <section aria-label="Create or Import Project" className="space-y-3">
            {/* Alight Motion-style Aspect Ratio Selector Pill */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Canvas format</span>
              <div
                role="group"
                aria-label="Project aspect ratio"
                className="inline-flex items-center rounded-full border border-border bg-muted/60 p-0.5"
              >
                {(['9:16', '16:9'] as const).map((ratio) => {
                  const preset = ASPECT_RATIO_PRESETS[ratio]
                  const selected = aspectRatio === ratio
                  return (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      aria-pressed={selected}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        selected
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <span
                        className={`inline-block rounded-[2px] border border-current ${
                          ratio === '9:16' ? 'h-3.5 w-2' : 'h-2 w-3.5'
                        }`}
                        aria-hidden="true"
                      />
                      <span>{preset.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreateAndOpen('New video')}
                className="group relative flex flex-col items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-6 text-primary-foreground shadow-md transition-transform active:scale-[0.98] hover:opacity-95 disabled:opacity-60"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary-foreground/15">
                  <Plus className="h-7 w-7 stroke-[2.5]" />
                </div>
                <div className="text-center">
                  <div className="text-base font-bold tracking-tight">+ New video</div>
                  <div className="text-xs text-primary-foreground/80">
                    {isCreating ? 'Creating...' : selectedPreset.label}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={handleImportClick}
                className="group flex flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-card px-4 py-6 text-foreground shadow-sm transition-all active:scale-[0.98] hover:border-primary/50 hover:bg-card/80"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                  <Upload className="h-6 w-6 text-primary" />
                </div>
                <div className="text-center">
                  <div className="text-base font-semibold tracking-tight">Import Project</div>
                  <div className="text-xs text-muted-foreground">.fcproj / .json / .zip</div>
                </div>
              </button>
            </div>
          </section>

          {/* Quick Tools Row */}
          <section aria-label="Quick Tools">
            <div className="grid grid-cols-4 gap-2 sm:gap-3">
              {QUICK_TOOLS.map((tool) => {
                const Icon = tool.icon
                return (
                  <button
                    key={tool.id}
                    type="button"
                    disabled={isCreating}
                    onClick={() => void handleCreateAndOpen(tool.defaultProjectName)}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-border bg-card/70 px-2 py-3 text-center transition-all active:scale-[0.97] hover:border-primary/40 hover:bg-card disabled:opacity-60"
                  >
                    <div
                      className={`flex h-9 w-9 items-center justify-center rounded-lg border ${tool.accentClass}`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <span className="text-[11px] sm:text-xs font-medium leading-tight text-foreground line-clamp-1">
                      {tool.label}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>

          {/* Error state */}
          {error && (
            <div className="panel-bg border border-destructive/50 rounded-xl p-4 text-destructive">
              <p className="font-medium">{t('projects.errorLoading')}</p>
              <p className="text-sm mt-1">{error}</p>
            </div>
          )}

          {/* Legacy IDB migration banners */}
          <div className="space-y-3">
            <LegacyMigrationBanner onMigrated={loadProjects} />
            <LegacyMigrationErrors onRetried={loadProjects} />
          </div>

          {/* Projects Section */}
          <section aria-label="Projects" className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold tracking-tight">Projects</h2>
              <span className="text-xs text-muted-foreground">
                {projects.length} {projects.length === 1 ? 'project' : 'projects'}
              </span>
            </div>

            {showInitialLoadingSpinner ? (
              <div className="py-16 flex items-center justify-center">
                <div className="text-center">
                  <div className="w-10 h-10 border-4 border-primary/20 border-t-primary rounded-full animate-spin mx-auto mb-3" />
                  <p className="text-sm text-muted-foreground">{t('projects.loadingProjects')}</p>
                </div>
              </div>
            ) : (
              <div>
                <ProjectList onEditProject={handleEditProject} onImportProject={handleImportClick} />
                <TrashSection />
              </div>
            )}
          </section>
        </main>
      </div>

      {/* Edit Project Dialog */}
      <Dialog open={!!editingProject} onOpenChange={(open) => !open && setEditingProject(null)}>
        <DialogContent className="max-w-[1200px] w-[95vw] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-2xl">{t('projects.form.editTitle')}</DialogTitle>
            <DialogDescription>{t('projects.form.editSubtitle')}</DialogDescription>
          </DialogHeader>
          {editingProject && (
            <EditProjectForm
              onSubmit={handleEditSubmit}
              onCancel={() => setEditingProject(null)}
              defaultValues={{
                name: editingProject.name,
                description: editingProject.description,
                width: editingProject.metadata.width,
                height: editingProject.metadata.height,
                fps: editingProject.metadata.fps,
              }}
              isSubmitting={isSubmitting}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Import Project Dialog */}
      <Dialog
        open={importDialogOpen}
        onOpenChange={(open) => {
          if (!open) handleCloseImportDialog()
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {importError
                ? t('projects.import.importFailedTitle')
                : isImporting
                  ? t('projects.import.importingTitle')
                  : t('projects.import.importTitle')}
            </DialogTitle>
            {!importError && !isImporting && pendingImportFile && (
              <DialogDescription>{t('projects.import.selectWhereToExtract')}</DialogDescription>
            )}
            {!importError && isImporting && importProgress && (
              <DialogDescription>
                {importProgress.stage === 'validating' && t('projects.import.stageValidating')}
                {importProgress.stage === 'extracting' &&
                  (importProgress.currentFile
                    ? t('projects.import.stageExtractingFile', {
                        file: importProgress.currentFile,
                      })
                    : t('projects.import.stageExtracting'))}
                {importProgress.stage === 'importing_media' &&
                  (importProgress.currentFile
                    ? t('projects.import.stageImportingFile', { file: importProgress.currentFile })
                    : t('projects.import.stageImporting'))}
                {importProgress.stage === 'linking' && t('projects.import.stageLinking')}
                {importProgress.stage === 'complete' && t('projects.import.stageComplete')}
              </DialogDescription>
            )}
          </DialogHeader>

          {importError && !pendingImportFile ? (
            <div className="space-y-4">
              <p className="text-sm text-destructive">{importError}</p>
              <Button variant="outline" className="w-full" onClick={handleCloseImportDialog}>
                {t('common.close')}
              </Button>
            </div>
          ) : isImporting && importProgress ? (
            <div className="space-y-4">
              <Progress value={importProgress.percent} className="h-2" />
              <p className="text-sm text-muted-foreground text-center">
                {Math.round(importProgress.percent)}%
              </p>
            </div>
          ) : pendingImportFile ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 p-3 bg-muted rounded-lg">
                <File className="w-8 h-8 text-muted-foreground flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-sm truncate">{pendingImportFile.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatFileSize(pendingImportFile.size)}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">{t('projects.import.destinationFolder')}</p>
                  {!destinationDir && isFileSystemAccessSupported() && (
                    <p className="text-xs text-muted-foreground">
                      {t('projects.import.useNewFolderIfNeeded')}
                    </p>
                  )}
                </div>
                {isFileSystemAccessSupported() ? (
                  <Button
                    variant="outline"
                    className="w-full justify-start gap-2"
                    onClick={handleSelectDestination}
                  >
                    <FolderOpen className="w-4 h-4" />
                    {destinationName ? (
                      <span className="truncate">{destinationName}</span>
                    ) : (
                      <span className="text-muted-foreground">
                        {t('projects.import.selectOrCreateFolder')}
                      </span>
                    )}
                  </Button>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {destinationName || 'Flow Cut storage'}
                  </p>
                )}

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useProjectsFolder}
                    onChange={(e) => setUseProjectsFolder(e.target.checked)}
                    className="w-4 h-4 rounded border-border accent-primary"
                  />
                  <span className="text-sm">
                    <Trans
                      i18nKey="projects.import.createInSubfolder"
                      values={{ folder: PROJECTS_FOLDER_NAME }}
                      components={{
                        code: <code className="text-xs bg-muted px-1 py-0.5 rounded" />,
                      }}
                    />
                  </span>
                </label>

                {importError && <p className="text-xs text-destructive">{importError}</p>}
                {destinationDir && !importError && (
                  <div className="p-3 bg-muted/50 rounded-lg border border-border">
                    <p className="text-xs text-muted-foreground mb-1">
                      {t('projects.import.mediaWillBeSavedTo')}
                    </p>
                    <p className="text-sm font-semibold text-foreground break-all">
                      {getFullDestinationPath()}
                    </p>
                  </div>
                )}
              </div>

              <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={handleCloseImportDialog}>
                  {t('common.cancel')}
                </Button>
                <Button onClick={handleStartImport} disabled={!destinationDir}>
                  {t('projects.import.startImport')}
                </Button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Settings / AI Status Dialog */}
      <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-primary" />
              Settings & AI Status
            </DialogTitle>
            <DialogDescription>
              Local workspace storage, language, and on-device AI engine status.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* Storage Status */}
            <div className="rounded-xl border border-border bg-muted/40 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <HardDrive className="h-4 w-4 text-primary" />
                  <span>Workspace Storage</span>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-500">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Ready
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {isFileSystemAccessSupported()
                  ? 'Native folder workspace active'
                  : `Automatic local storage (${workspaceRoot?.name || 'freecut-workspace'})`}
              </p>
              {isFileSystemAccessSupported() && (
                <div className="pt-1">
                  <WorkspaceIndicator />
                </div>
              )}
            </div>

            {/* AI Engines Status */}
            <div className="rounded-xl border border-border bg-muted/40 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">On-Device AI Acceleration</span>
                <span className="text-xs text-muted-foreground">
                  {hasWebGpu ? 'WebGPU + WASM' : 'WASM'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {QUICK_TOOLS.map((tool) => (
                  <div
                    key={tool.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-2.5 py-2"
                  >
                    <span className="font-medium truncate">{tool.label}</span>
                    <span className="text-emerald-500 shrink-0 ml-1">Ready</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Language */}
            <div className="flex items-center justify-between rounded-xl border border-border bg-muted/40 p-3">
              <span className="text-sm font-medium">Language</span>
              <LanguageSwitcher size="sm" align="end" side="top" />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" className="w-full" onClick={() => setSettingsDialogOpen(false)}>
              {t('common.close', 'Close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
            }
