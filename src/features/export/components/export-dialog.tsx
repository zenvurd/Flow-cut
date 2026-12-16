import { useState, useEffect, useMemo, useRef, useCallback, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, Smartphone, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from 'sonner'
import type {
  ExportSettings,
  ExportMode,
  ExtendedExportSettings,
  CompositionInputProps,
  SubtitleExportMode,
} from '@/types/export'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import { useClientRender } from '../hooks/use-client-render'
import { useExportDialogView } from '../hooks/use-export-dialog-view'
import {
  buildRenderJob,
  buildSegmentJobs,
  rangesFromFixedDuration,
  rangesFromMarkers,
} from '../utils/build-render-job'
import { useRenderQueueStore, type RenderJob } from '../stores/render-queue-store'
import {
  getActiveExportSequenceId,
  getExportableSequence,
  listExportableSequences,
  type ExportableSequence,
} from '@/features/export/deps/timeline-compositions'
import {
  addItems,
  addKeyframes,
  addTransition,
  setTracks,
  useItemsStore,
  useTimelineSettingsStore,
} from '@/features/editor/deps/timeline-store'
import { framesToSeconds } from '@/shared/utils/time-utils'
import type { ExportPreflightResult } from '../utils/export-preflight'
import { assessExportPreflight } from '../utils/export-preflight'
import {
  getDefaultVideoCodec,
  estimateFileSize,
  mapToClientSettings,
  type ClientCodec,
  type ClientVideoContainer,
  type ClientAudioContainer,
} from '../deps/renderer'
import { ExportDialogHeading } from './export-dialog-heading'
import { ExportSettingsView } from './export-settings-view'
import { ExportProgressView } from './export-progress-view'
import { ExportCompleteView } from './export-complete-view'
import { ExportNoticeView } from './export-notice-view'
import { useBrokenMediaIds, useMediaMetadataById } from '../deps/media-library'
import { assessSmartCopyEligibility } from '../utils/smart-copy'
import { resolveVideoBitrate } from '../deps/renderer'
import { detectTranscriptSubtitles, getSubtitleModeOptions } from '../utils/export-subtitles'
import {
  findDominantVideoMediaId,
  getExportRange,
  getQueueRange,
  getSegmentWindow,
  getTimelineDurationFrames,
  hasInOutRange,
} from '../utils/export-range'
import {
  areExportActionsDisabled,
  doesPreflightBlockExport,
  resolveFallbackCodec,
  resolveSupportedContainer,
} from '../utils/export-capabilities'
import {
  EXPORT_PRESETS,
  findActivePresetId,
  getResolutionOptions,
  getVideoCodecOptions,
  getVideoContainerOptions,
  scaledResolution,
  type ExportPreset,
} from '../utils/export-options'

export interface ExportDialogProps {
  open: boolean
  onClose: () => void
  /** Open the render queue panel (called after jobs are added to the queue). */
  onOpenRenderQueue?: () => void
}

interface TimelineProjectBackup {
  version: 1
  exportedAt: string
  sequenceId: string | null
  sequenceName: string
  width: number
  height: number
  fps: number
  inPoint: number | null
  outPoint: number | null
  tracks: TimelineTrack[]
  items: TimelineItem[]
  transitions: unknown[]
  keyframes: unknown[]
  markers: unknown[]
}

function getDefaultCodecForFormat(format: 'mp4' | 'webm'): ExportSettings['codec'] {
  return getDefaultVideoCodec(format)
}

function getMobileSafe720pResolution(
  projectWidth: number,
  projectHeight: number,
): { width: number; height: number } {
  const shortSide = Math.min(projectWidth, projectHeight)
  if (shortSide <= 720) {
    return { width: projectWidth, height: projectHeight }
  }
  return scaledResolution(projectWidth, projectHeight, 720 / shortSide)
}

function formatTimecode(frames: number, fps: number): string {
  const safeFps = fps > 0 ? fps : 30
  const totalSeconds = Math.max(0, frames / safeFps)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = Math.floor(totalSeconds % 60)
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`
  }
  return `${mm}:${ss}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidTrack(value: unknown): value is TimelineTrack {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.name === 'string'
  )
}

function isValidTimelineItem(value: unknown): value is TimelineItem {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.trackId === 'string' &&
    typeof value.type === 'string' &&
    typeof value.from === 'number' &&
    Number.isFinite(value.from) &&
    typeof value.durationInFrames === 'number' &&
    Number.isFinite(value.durationInFrames)
  )
}

function flattenBackupKeyframes(rawKeyframes: unknown[]): Parameters<typeof addKeyframes>[0] {
  const flat: Parameters<typeof addKeyframes>[0] = []
  for (const entry of rawKeyframes) {
    if (!isRecord(entry) || typeof entry.itemId !== 'string') continue
    if (
      typeof entry.property === 'string' &&
      typeof entry.frame === 'number' &&
      typeof entry.value === 'number'
    ) {
      flat.push(entry as unknown as Parameters<typeof addKeyframes>[0][number])
      continue
    }
    if (Array.isArray(entry.animations)) {
      for (const animation of entry.animations) {
        if (
          !isRecord(animation) ||
          typeof animation.property !== 'string' ||
          !Array.isArray(animation.keyframes)
        ) {
          continue
        }
        for (const keyframe of animation.keyframes) {
          if (
            !isRecord(keyframe) ||
            typeof keyframe.frame !== 'number' ||
            typeof keyframe.value !== 'number'
          ) {
            continue
          }
          flat.push({
            itemId: entry.itemId,
            property: animation.property as Parameters<typeof addKeyframes>[0][number]['property'],
            frame: keyframe.frame,
            value: keyframe.value,
            easing: (typeof keyframe.easing === 'string'
              ? keyframe.easing
              : 'linear') as Parameters<typeof addKeyframes>[0][number]['easing'],
          })
        }
      }
    }
  }
  return flat
}

export function ExportDialog({ open, onClose, onOpenRenderQueue }: ExportDialogProps) {
  const { t } = useTranslation()
  // Which sequence to export (Main or a standalone tab). Snapshotted when the
  // dialog opens (reset to the active tab) and re-read when the picker changes.
  // Sourced read-only so the editor view is never disturbed; the timeline isn't
  // edited while the modal is up, so a snapshot on open is sufficient.
  const [selectedSequenceId, setSelectedSequenceId] = useState<string | null>(null)
  const [sequenceOptions, setSequenceOptions] = useState<
    Array<{ id: string | null; name: string }>
  >([])
  const [exportable, setExportable] = useState<ExportableSequence>(() =>
    getExportableSequence(null),
  )
  useEffect(() => {
    if (!open) return
    const id = getActiveExportSequenceId()
    setSelectedSequenceId(id)
    setSequenceOptions(listExportableSequences())
    setExportable(getExportableSequence(id))
  }, [open])
  const handleSelectSequence = useCallback((id: string | null) => {
    setSelectedSequenceId(id)
    setExportable(getExportableSequence(id))
  }, [])

  // Resolution + timeline data all follow the selected sequence.
  const projectWidth = exportable.width
  const projectHeight = exportable.height
  const fps = exportable.fps
  const tracks = exportable.tracks
  const items = exportable.items
  const transitions = exportable.transitions
  const keyframes = exportable.keyframes
  const inPoint = exportable.inPoint
  const outPoint = exportable.outPoint
  const brokenMediaIds = useBrokenMediaIds()
  const enqueueJobs = useRenderQueueStore((s) => s.enqueueJobs)

  const mobile720pResolution = useMemo(
    () => getMobileSafe720pResolution(projectWidth, projectHeight),
    [projectWidth, projectHeight],
  )
  const [mobileSafe30fps, setMobileSafe30fps] = useState(true)
  const [settings, setSettings] = useState<ExportSettings>(() => ({
    codec: getDefaultCodecForFormat('mp4'),
    quality: 'medium',
    resolution: getMobileSafe720pResolution(projectWidth, projectHeight),
    rateControl: 'auto',
    smartCopy: true,
  }))

  const [exportMode, setExportMode] = useState<ExportMode>('video')
  const [videoContainer, setVideoContainer] = useState<ClientVideoContainer>('mp4')
  const [audioContainer, setAudioContainer] = useState<ClientAudioContainer>('mp3')
  const [subtitleMode, setSubtitleMode] = useState<SubtitleExportMode>('burn')
  const [renderWholeProject, setRenderWholeProject] = useState(false)
  const wasOpenRef = useRef(false)
  const backupInputRef = useRef<HTMLInputElement>(null)

  const exportFps = useMemo(() => (mobileSafe30fps ? Math.min(fps, 30) : fps), [fps, mobileSafe30fps])

  const dominantVideoMediaId = useMemo(() => findDominantVideoMediaId(items), [items])
  const sourceMedia = useMediaMetadataById(dominantVideoMediaId)
  const sourceVideo = useMemo(
    () =>
      sourceMedia && sourceMedia.bitrate > 0
        ? {
            bitrate: sourceMedia.bitrate,
            fps: sourceMedia.fps,
            codec: sourceMedia.codec,
          }
        : undefined,
    [sourceMedia],
  )

  // Check if in/out points are set
  const hasInOutPoints = hasInOutRange(inPoint, outPoint)
  const hasTranscriptSubtitles = useMemo(() => detectTranscriptSubtitles(items), [items])
  // Soft (toggleable) subtitle tracks only work for Matroska (WebM/MKV). MP4/MOV
  // can't — mediabunny's WebVTT-in-ISOBMFF muxing is broken and players barely
  // support it anyway — so the "Embedded track" option is hidden there.
  const subtitleModeOptions = useMemo(
    () => getSubtitleModeOptions(videoContainer),
    [videoContainer],
  )
  // Coerce away a now-unavailable mode (e.g. "embedded" after switching to MP4).
  const effectiveSubtitleMode = subtitleModeOptions.includes(subtitleMode) ? subtitleMode : 'burn'

  // Calculate export range
  const exportRange = useMemo(
    () =>
      getExportRange({
        renderWholeProject,
        inPoint,
        outPoint,
        timelineDurationFrames: getTimelineDurationFrames(items),
      }),
    [items, inPoint, outPoint, renderWholeProject],
  )

  const resolvedVideoBitrate = useMemo(
    () =>
      resolveVideoBitrate({
        codec: settings.codec,
        quality: settings.quality,
        width: settings.resolution.width,
        height: settings.resolution.height,
        fps: exportFps,
        rateControl: settings.rateControl,
        customBitrate: settings.videoBitrate,
        sourceVideo,
      }),
    [
      exportFps,
      settings.codec,
      settings.quality,
      settings.rateControl,
      settings.resolution.height,
      settings.resolution.width,
      settings.videoBitrate,
      sourceVideo,
    ],
  )

  const previewClientSettings = useMemo(() => {
    const mapped = mapToClientSettings({ ...settings, sourceVideo }, exportFps)
    mapped.container = videoContainer
    return mapped
  }, [exportFps, settings, sourceVideo, videoContainer])

  const smartCopyAssessment = useMemo(
    () =>
      assessSmartCopyEligibility({
        settings: previewClientSettings,
        tracks,
        items,
        transitions,
        keyframes,
        fps,
        width: projectWidth,
        height: projectHeight,
        inPoint: renderWholeProject || !hasInOutPoints ? null : inPoint,
        outPoint: renderWholeProject || !hasInOutPoints ? null : outPoint,
        source: sourceMedia,
      }),
    [
      fps,
      hasInOutPoints,
      inPoint,
      items,
      keyframes,
      outPoint,
      previewClientSettings,
      projectHeight,
      projectWidth,
      renderWholeProject,
      sourceMedia,
      tracks,
      transitions,
    ],
  )

  const smartCopyWillRun = settings.smartCopy !== false && smartCopyAssessment.eligible
  const estimatedFileSizeBytes = useMemo(
    () =>
      smartCopyWillRun && sourceMedia
        ? sourceMedia.fileSize
        : estimateFileSize(previewClientSettings, framesToSeconds(exportRange.duration, fps)),
    [exportRange.duration, fps, previewClientSettings, smartCopyWillRun, sourceMedia],
  )

  const preflightComposition = useMemo<CompositionInputProps>(
    () => ({
      fps,
      durationInFrames: exportRange.duration,
      width: projectWidth,
      height: projectHeight,
      tracks,
      transitions,
      keyframes,
    }),
    [exportRange.duration, fps, keyframes, projectHeight, projectWidth, tracks, transitions],
  )

  const resolutionOptions = useMemo(
    () => getResolutionOptions(projectWidth, projectHeight, t),
    [projectWidth, projectHeight, t],
  )

  // Which preset (if any) the current settings exactly match. null = "Custom".
  const activePresetId = useMemo(
    () => findActivePresetId(videoContainer, settings, projectWidth, projectHeight),
    [videoContainer, settings, projectWidth, projectHeight],
  )

  const applyPreset = (preset: ExportPreset) => {
    setVideoContainer(preset.container)
    const nextResolution = scaledResolution(projectWidth, projectHeight, preset.scale)
    setMobileSafe30fps(
      nextResolution.width === mobile720pResolution.width &&
        nextResolution.height === mobile720pResolution.height,
    )
    setSettings((prev) => ({
      ...prev,
      codec: preset.codec,
      quality: preset.quality,
      rateControl: 'auto',
      videoBitrate: undefined,
      smartCopy: true,
      resolution: nextResolution,
    }))
  }

  const applyMobileSafe720pPreset = () => {
    setExportMode('video')
    setVideoContainer('mp4')
    setMobileSafe30fps(true)
    setSettings((prev) => ({
      ...prev,
      codec: getDefaultCodecForFormat('mp4'),
      quality: 'medium',
      rateControl: 'auto',
      videoBitrate: undefined,
      resolution: mobile720pResolution,
    }))
  }

  const applyFullHd1080pPreset = () => {
    setExportMode('video')
    setMobileSafe30fps(false)
    setSettings((prev) => ({
      ...prev,
      resolution: { width: projectWidth, height: projectHeight },
    }))
  }

  const isMobileSafe720pActive =
    mobileSafe30fps &&
    settings.resolution.width === mobile720pResolution.width &&
    settings.resolution.height === mobile720pResolution.height

  const isNative1080pActive =
    settings.resolution.width === projectWidth &&
    settings.resolution.height === projectHeight &&
    !isMobileSafe720pActive

  // Sync resolution to mobile-safe 720p when project dimensions change
  useEffect(() => {
    setSettings((prev) => ({
      ...prev,
      resolution: getMobileSafe720pResolution(projectWidth, projectHeight),
    }))
  }, [projectWidth, projectHeight])

  const handleSaveProjectBackup = () => {
    try {
      const seq = getExportableSequence(selectedSequenceId)
      const selectedOption = sequenceOptions.find((opt) => opt.id === selectedSequenceId)
      const sequenceName = selectedOption?.name ?? 'Main Timeline'
      const backup: TimelineProjectBackup = {
        version: 1,
        exportedAt: new Date().toISOString(),
        sequenceId: selectedSequenceId,
        sequenceName,
        width: seq.width,
        height: seq.height,
        fps: seq.fps,
        inPoint: seq.inPoint,
        outPoint: seq.outPoint,
        tracks: seq.tracks,
        items: seq.items,
        transitions: seq.transitions,
        keyframes: seq.keyframes,
        markers: seq.markers,
      }
      const json = JSON.stringify(backup, null, 2)
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const safeName = sequenceName
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '')
      const dateStamp = new Date().toISOString().slice(0, 10)
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeName || 'flow-cut-project'}-${dateStamp}.json`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      toast.success('Project backup (.json) saved.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save project backup.')
    }
  }

  const handleLoadProjectBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const raw = await file.text()
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed) || !Array.isArray(parsed.tracks) || !Array.isArray(parsed.items)) {
        throw new Error('Invalid project backup JSON: missing tracks or items.')
      }

      const validTracks = parsed.tracks.filter(isValidTrack)
      const validItems = parsed.items.filter(isValidTimelineItem)
      if (validTracks.length !== parsed.tracks.length || validItems.length !== parsed.items.length) {
        throw new Error('Project backup contains malformed track or clip entries.')
      }

      if (typeof parsed.fps === 'number' && Number.isFinite(parsed.fps) && parsed.fps > 0) {
        const settingsStore = useTimelineSettingsStore.getState() as unknown as Record<
          string,
          unknown
        >
        if (typeof settingsStore.setFps === 'function') {
          ;(settingsStore.setFps as (value: number) => void)(parsed.fps)
        } else {
          useTimelineSettingsStore.setState({ fps: parsed.fps })
        }
      }

      setTracks(validTracks)

      const itemsStore = useItemsStore.getState() as unknown as Record<string, unknown>
      if (typeof itemsStore.setItems === 'function') {
        ;(itemsStore.setItems as (nextItems: TimelineItem[]) => void)(validItems)
      } else if (typeof itemsStore.removeItems === 'function') {
        const existingIds = useItemsStore.getState().items.map((item) => item.id)
        if (existingIds.length > 0) {
          ;(itemsStore.removeItems as (ids: string[]) => void)(existingIds)
        }
        if (validItems.length > 0) {
          addItems(validItems)
        }
      } else {
        useItemsStore.setState({ items: validItems })
      }

      if (Array.isArray(parsed.keyframes) && parsed.keyframes.length > 0) {
        const flatKeyframes = flattenBackupKeyframes(parsed.keyframes)
        if (flatKeyframes.length > 0) {
          addKeyframes(flatKeyframes)
        }
      }

      if (Array.isArray(parsed.transitions)) {
        for (const transition of parsed.transitions) {
          if (
            isRecord(transition) &&
            typeof transition.leftClipId === 'string' &&
            typeof transition.rightClipId === 'string' &&
            typeof transition.type === 'string' &&
            typeof transition.durationInFrames === 'number'
          ) {
            try {
              addTransition(
                transition.leftClipId,
                transition.rightClipId,
                transition.type as Parameters<typeof addTransition>[2],
                transition.durationInFrames,
              )
            } catch {
              // Skip invalid or overlapping transition entries gracefully.
            }
          }
        }
      }

      setExportable(getExportableSequence(selectedSequenceId))
      toast.success(
        `Restored project backup (${validItems.length} clip${validItems.length === 1 ? '' : 's'}).`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not restore project backup.')
    } finally {
      event.target.value = ''
    }
  }

  // Render hook
  const clientRender = useClientRender()

  const {
    progress,
    progressMessage,
    renderedFrames,
    totalFrames,
    status,
    error,
    startExport,
    cancelExport,
    downloadVideo,
    resetState,
    getSupportedCodecs,
  } = clientRender

  const [supportedVideoCodecs, setSupportedVideoCodecs] = useState<ClientCodec[] | null>(null)
  const [isCheckingVideoSupport, setIsCheckingVideoSupport] = useState(false)
  const [videoSupportError, setVideoSupportError] = useState<string | null>(null)
  const [preflight, setPreflight] = useState<ExportPreflightResult | null>(null)

  const {
    view,
    setView,
    elapsedSeconds,
    previewUrl,
    isVideoResult,
    preventClose,
    handleClose,
    resetView,
  } = useExportDialogView({ status, result: clientRender.result, resetState, onClose })

  // Assemble the extended settings the render pipeline expects from the dialog
  // state. Shared by "Export now" and the "Add to queue" actions.
  const buildExtendedSettings = (): ExtendedExportSettings => ({
    ...settings,
    sourceVideo,
    mode: exportMode,
    videoContainer: exportMode === 'video' ? videoContainer : undefined,
    audioContainer: exportMode === 'audio' ? audioContainer : undefined,
    subtitleMode: exportMode === 'video' ? effectiveSubtitleMode : undefined,
    renderWholeProject,
  })

  // Start export
  const handleStartExport = async () => {
    setView('progress')
    await startExport(buildExtendedSettings())
  }

  // Close the export dialog and open the queue panel. Called BEFORE building
  // jobs so picking an option gives instant feedback while the (single) codec
  // probe + job assembly run.
  const revealQueue = () => {
    onClose()
    onOpenRenderQueue?.()
  }

  // Capture settings synchronously (the dialog unmounts on reveal), reveal the
  // queue, then build + enqueue. One codec probe covers the whole batch.
  const enqueueAndReveal = async (
    build: (settings: ExtendedExportSettings) => Promise<RenderJob[]>,
  ) => {
    const extendedSettings = buildExtendedSettings()
    revealQueue()
    try {
      const jobs = await build(extendedSettings)
      if (jobs.length === 0) return
      enqueueJobs(jobs)
      toast.success(t('export.renderQueue.addedToast', { count: jobs.length }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('export.renderQueue.buildFailed'))
    }
  }

  // Re-read the selected sequence at click time so a queued export always
  // reflects the current timeline, not a snapshot that went stale while the
  // dialog stayed open.
  const captureSelection = () => getExportableSequence(selectedSequenceId)

  const handleAddCurrentRange = () => {
    const seq = captureSelection()
    void enqueueAndReveal(async (extendedSettings) => [
      await buildRenderJob({
        settings: extendedSettings,
        ...getQueueRange(seq, renderWholeProject),
        sequence: seq,
      }),
    ])
  }

  const handleAddMarkerSegments = () => {
    const seq = captureSelection()
    const { start, end } = getSegmentWindow(seq, renderWholeProject)
    const ranges = rangesFromMarkers(seq.markers, start, end)
    if (ranges.length <= 1) {
      toast.info(t('export.renderQueue.noMarkers'))
      return
    }
    void enqueueAndReveal((extendedSettings) =>
      buildSegmentJobs(
        extendedSettings,
        ranges,
        (i) => t('export.renderQueue.partLabel', { n: i + 1 }),
        seq,
      ),
    )
  }

  const handleSplitChunks = (seconds: number) => {
    const seq = captureSelection()
    const { start, end } = getSegmentWindow(seq, renderWholeProject)
    const ranges = rangesFromFixedDuration(start, end, Math.max(1, Math.round(seconds * seq.fps)))
    if (ranges.length === 0) {
      toast.info(t('export.renderQueue.nothingToRender'))
      return
    }
    void enqueueAndReveal((extendedSettings) =>
      buildSegmentJobs(
        extendedSettings,
        ranges,
        (i) => t('export.renderQueue.partLabel', { n: i + 1 }),
        seq,
      ),
    )
  }

  // Reset to mobile-safe 720p 30fps default when dialog opens/closes
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      resetView()
      setExportMode('video')
      setVideoContainer('mp4')
      setAudioContainer('mp3')
      setSubtitleMode('burn')
      setRenderWholeProject(false)
      setMobileSafe30fps(true)
      setSettings({
        codec: getDefaultCodecForFormat('mp4'),
        quality: 'medium',
        resolution: getMobileSafe720pResolution(projectWidth, projectHeight),
        rateControl: 'auto',
        smartCopy: true,
      })
      resetState()
      setPreflight(null)
    }

    if (!open && wasOpenRef.current) {
      resetView()
      resetState()
      setPreflight(null)
    }

    wasOpenRef.current = open
  }, [open, projectHeight, projectWidth, resetState, resetView])

  useEffect(() => {
    if (!open || view !== 'settings' || exportMode !== 'video') return

    let cancelled = false
    setIsCheckingVideoSupport(true)
    setVideoSupportError(null)
    setSupportedVideoCodecs(null)

    void getSupportedCodecs({
      resolution: settings.resolution,
      bitrate: resolvedVideoBitrate,
    })
      .then((codecs) => {
        if (cancelled) return
        setSupportedVideoCodecs(codecs)
      })
      .catch((err) => {
        if (cancelled) return
        const message = err instanceof Error ? err.message : t('export.errors.verifyCodec')
        setVideoSupportError(message)
      })
      .finally(() => {
        if (!cancelled) {
          setIsCheckingVideoSupport(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [exportMode, getSupportedCodecs, open, resolvedVideoBitrate, settings.resolution, view, t])

  const videoContainerOptions = useMemo(
    () => getVideoContainerOptions(supportedVideoCodecs, t),
    [supportedVideoCodecs, t],
  )

  const codecOptions = useMemo(
    () => getVideoCodecOptions(supportedVideoCodecs, videoContainer),
    [supportedVideoCodecs, videoContainer],
  )

  const hasCapabilityData = supportedVideoCodecs !== null && !videoSupportError
  const hasSupportedVideoPath = videoContainerOptions.some((option) => option.supported)
  useEffect(() => {
    if (exportMode !== 'video' || !hasCapabilityData) return

    const nextContainer = resolveSupportedContainer(videoContainerOptions, videoContainer)
    if (nextContainer === null) return

    setVideoContainer(nextContainer)
  }, [exportMode, hasCapabilityData, videoContainer, videoContainerOptions])

  // Codec the probe rules out: fall back to one it can encode, unless smart
  // copy keeps the source bytes (and their codec) untouched.
  const fallbackCodec = smartCopyWillRun ? null : resolveFallbackCodec(codecOptions, settings.codec)
  useEffect(() => {
    if (fallbackCodec === null) return

    setSettings((prev) => ({ ...prev, codec: fallbackCodec }))
  }, [fallbackCodec])

  useEffect(() => {
    if (!open || view !== 'settings') {
      setPreflight(null)
      return
    }

    if (exportMode === 'video' && supportedVideoCodecs === null && !videoSupportError) {
      setPreflight(null)
      return
    }

    let cancelled = false
    const settingsForPreflight: ExtendedExportSettings = {
      ...settings,
      sourceVideo,
      mode: exportMode,
      videoContainer: exportMode === 'video' ? videoContainer : undefined,
      audioContainer: exportMode === 'audio' ? audioContainer : undefined,
      subtitleMode: exportMode === 'video' ? effectiveSubtitleMode : undefined,
      renderWholeProject,
    }

    void assessExportPreflight({
      settings: settingsForPreflight,
      fps,
      composition: preflightComposition,
      durationFrames: exportRange.duration,
      supportedVideoCodecs: supportedVideoCodecs ?? [],
      brokenMediaIds,
      smartCopyAssessment,
    }).then((result) => {
      if (!cancelled) setPreflight(result)
    })

    return () => {
      cancelled = true
    }
  }, [
    audioContainer,
    brokenMediaIds,
    effectiveSubtitleMode,
    exportMode,
    exportRange.duration,
    fps,
    hasTranscriptSubtitles,
    open,
    preflightComposition,
    renderWholeProject,
    settings,
    smartCopyAssessment,
    sourceVideo,
    supportedVideoCodecs,
    videoContainer,
    videoSupportError,
    view,
  ])

  const preflightBlocksExport = doesPreflightBlockExport(preflight)
  const exportActionsDisabled = areExportActionsDisabled({
    exportMode,
    smartCopyWillRun,
    hasSupportedVideoPath,
    isCheckingVideoSupport,
    preflightBlocksExport,
  })

  const fileSize = clientRender.result?.fileSize

  return (
    <Dialog open={open} onOpenChange={handleClose} modal>
      <DialogContent
        className={`gap-3 overflow-hidden overflow-y-hidden p-4 sm:p-6 ${
          view === 'settings'
            ? 'sm:max-w-[900px]'
            : view === 'complete' && isVideoResult
              ? 'sm:max-w-[640px]'
              : 'sm:max-w-[500px]'
        }`}
        hideCloseButton={preventClose}
        onPointerDownOutside={(e) => preventClose && e.preventDefault()}
        onEscapeKeyDown={(e) => preventClose && e.preventDefault()}
      >
        {/* Zone 1: Compact Header */}
        <div
          className={
            view === 'settings'
              ? 'shrink-0 space-y-2 border-b pb-2.5 pr-8'
              : 'shrink-0 pr-8'
          }
        >
          <ExportDialogHeading view={view} />
          {view === 'settings' && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-border bg-muted/50 px-2 py-1 font-mono tabular-nums text-muted-foreground">
                <span className="font-sans font-medium text-foreground">In</span>
                <span>{formatTimecode(exportRange.start, fps)}</span>
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-border bg-muted/50 px-2 py-1 font-mono tabular-nums text-muted-foreground">
                <span className="font-sans font-medium text-foreground">Out</span>
                <span>{formatTimecode(exportRange.end, fps)}</span>
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-border bg-muted/50 px-2 py-1 font-mono tabular-nums text-muted-foreground">
                <span className="font-sans font-medium text-foreground">Duration</span>
                <span>{formatTimecode(exportRange.duration, fps)}</span>
              </span>
            </div>
          )}
        </div>

        {/* Zone 2: Scrollable Body */}
        <div className="flex-1 overflow-y-auto min-h-0 pr-1 space-y-3 overscroll-contain">
          {view === 'settings' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={isMobileSafe720pActive ? 'default' : 'outline'}
                    className="h-8 gap-1.5 text-xs"
                    onClick={applyMobileSafe720pPreset}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>720p 30fps (Mobile Safe)</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={isNative1080pActive ? 'default' : 'outline'}
                    className="h-8 text-xs"
                    onClick={applyFullHd1080pPreset}
                  >
                    <span>
                      1080p ({projectWidth}×{projectHeight})
                    </span>
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    onClick={handleSaveProjectBackup}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Save Project Backup (.json)</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    onClick={() => backupInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Load Project Backup (.json)</span>
                  </Button>
                  <input
                    ref={backupInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(event) => void handleLoadProjectBackup(event)}
                  />
                </div>
              </div>

              <ExportSettingsView
                sequencePicker={{
                  options: sequenceOptions,
                  selectedId: selectedSequenceId,
                  onSelect: handleSelectSequence,
                }}
                modeToggle={{ mode: exportMode, onChange: setExportMode }}
                rangeSummary={{
                  range: exportRange,
                  fps,
                  hasInOutPoints,
                  renderWholeProject,
                  onRenderWholeProjectChange: setRenderWholeProject,
                }}
                preflight={preflight}
                video={{
                  presets: {
                    presets: EXPORT_PRESETS,
                    activePresetId,
                    onApplyPreset: applyPreset,
                  },
                  alerts: {
                    isCheckingSupport: isCheckingVideoSupport,
                    supportError: videoSupportError,
                    hasSupportedPath: hasSupportedVideoPath,
                    width: settings.resolution.width,
                    height: settings.resolution.height,
                  },
                  format: {
                    settings,
                    setSettings,
                    container: videoContainer,
                    setContainer: setVideoContainer,
                    containerOptions: videoContainerOptions,
                    codecOptions,
                    resolutionOptions,
                    projectWidth,
                    projectHeight,
                  },
                  rateControl: {
                    settings,
                    setSettings,
                    resolvedVideoBitrate,
                    sourceVideo,
                  },
                  smartCopy: {
                    settings,
                    setSettings,
                    assessment: smartCopyAssessment,
                    willRun: smartCopyWillRun,
                    resolvedVideoBitrate,
                    estimatedFileSizeBytes,
                    sourceVideo,
                  },
                  subtitles: {
                    mode: effectiveSubtitleMode,
                    onModeChange: setSubtitleMode,
                    modeOptions: subtitleModeOptions,
                    hasTranscriptSubtitles,
                  },
                }}
                audio={{
                  settings,
                  setSettings,
                  container: audioContainer,
                  setContainer: setAudioContainer,
                }}
                footer={{
                  mode: exportMode,
                  actionsDisabled: exportActionsDisabled,
                  onClose: handleClose,
                  onExport: handleStartExport,
                  onAddCurrentRange: handleAddCurrentRange,
                  onAddMarkerSegments: handleAddMarkerSegments,
                  onSplitChunks: handleSplitChunks,
                }}
              />
            </>
          )}

          {/* Progress View */}
          {view === 'progress' && (
            <ExportProgressView
              progress={progress}
              progressMessage={progressMessage}
              renderedFrames={renderedFrames}
              totalFrames={totalFrames}
              status={status}
              elapsedSeconds={elapsedSeconds}
              onCancel={cancelExport}
            />
          )}

          {/* Complete View */}
          {view === 'complete' && (
            <ExportCompleteView
              mode={exportMode}
              previewUrl={previewUrl}
              isVideoResult={isVideoResult}
              fileSize={fileSize}
              elapsedSeconds={elapsedSeconds}
              onClose={handleClose}
              onDownload={downloadVideo}
            />
          )}

          {/* Error View */}
          {view === 'error' && (
            <ExportNoticeView variant="error" message={error} onClose={handleClose} />
          )}

          {/* Cancelled View */}
          {view === 'cancelled' && (
            <ExportNoticeView variant="cancelled" message={null} onClose={handleClose} />
          )}
        </div>

        {/* Zone 3: Sticky Footer */}
        {view === 'settings' && (
          <div className="shrink-0 pt-3 border-t bg-background flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleClose}
              className="flex-1 sm:flex-none"
            >
              {t('common.cancel', { defaultValue: 'Cancel' })}
            </Button>
            <Button
              type="button"
              disabled={exportActionsDisabled}
              onClick={() => void handleStartExport()}
              className="flex-1 sm:flex-none gap-1.5"
            >
              <Download className="h-4 w-4" />
              <span>
                {exportMode === 'audio'
                  ? t('export.actions.exportAudio', { defaultValue: 'Export Audio' })
                  : t('export.actions.exportVideo', { defaultValue: 'Export / Render' })}
              </span>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
