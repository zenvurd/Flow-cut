import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Captions,
  Download,
  FileUp,
  Loader2,
  RefreshCw,
  Scissors,
  Volume2,
  WandSparkles,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { SliderInput } from '@/shared/ui/property-controls'
import {
  addEffects,
  addItemsOnNewTracks,
  applyAnimationPreset,
  captureAnimationFromItem,
  updateItem,
  updateTransition,
  useItemsStore,
  useKeyframesStore,
  useTimelineSettingsStore,
  useTransitionsStore,
} from '@/features/editor/deps/timeline-store'
import {
  buildCaptionTrack,
  buildTranscriberCaptionItems,
  importMediaLibraryService,
  useMediaLibraryStore,
} from '@/features/editor/deps/media-library'
import { useProjectStore } from '@/features/editor/deps/projects'
import { useSelectionStore } from '@/shared/state/selection'
import { usePlaybackStore } from '@/shared/state/playback'
import {
  KOKORO_VOICEOVER_SIMILARITY_RANGE,
  KOKORO_VOICEOVER_SPEED_RANGE,
  KOKORO_VOICEOVER_STABILITY_RANGE,
  KOKORO_VOICE_TUNE_PRESETS,
  useKokoroVoiceoverStore,
  type KokoroVoiceGender,
  type KokoroVoiceLanguage,
  type KokoroVoiceTune,
} from '@/shared/state/kokoro-voiceover-store'
import { createLogger } from '@/shared/logging/logger'
import { transitionRegistry } from '@/shared/timeline/transitions'
import {
  CAPTION_INTERVAL_MODE_OPTIONS,
  createTranscriptCaptionsFromText,
  parseTranscriberCaptionFile,
  parseTranscriberCaptionJson,
  serializeTranscriberCaptionsToSrt,
  sliceCaptionsByIntervalMode,
  type CaptionIntervalMode,
  type TranscriberCaption,
} from '@/shared/utils/transcriber-ai-captions'
import type { AudioItem, TimelineItem, TimelineTrack } from '@/types/timeline'
import type { AnimationPreset } from '@/infrastructure/storage'
import {
  KOKORO_VOICE_GENDER_OPTIONS,
  KOKORO_VOICE_LANGUAGE_OPTIONS,
  getFilteredKokoroVoiceOptions,
} from '../services/kokoro-tts-service'
import {
  checkKokoroServerConnection,
  downloadBlobForWebOrAndroid,
  downloadVoiceoverFile,
  generateKokoroVoiceover,
  previewKokoroVoice,
  type KokoroPreviewPlayback,
} from '../services/kokoro-voiceover-service'
import type {
  PortableEffectPreset,
  PortableTextStylePreset,
  PortableTransitionPreset,
} from '../utils/caption-preset-files'
import {
  parseEffectPresetFile,
  parseTextStylePresetPack,
  parseTransitionPresetFile,
} from '../utils/caption-preset-files'

const ENDPOINT_STORAGE_KEY = 'freecut:transcriber-ai:endpoint'
const TEXT_PRESETS_STORAGE_KEY = 'freecut:transcriber-ai:text-presets'
const EFFECT_PRESETS_STORAGE_KEY = 'freecut:transcriber-ai:effect-presets'
const TRANSITION_PRESETS_STORAGE_KEY = 'freecut:transcriber-ai:transition-presets'
const MIN_SILENCE_GAP_SECONDS = 0.4
const SILENCE_RMS_THRESHOLD = 0.008
const logger = createLogger('TranscriberAiCaptionsPanel')

const TEXT_STYLE_FIELDS = [
  'fontSize',
  'fontFamily',
  'fontWeight',
  'fontStyle',
  'underline',
  'color',
  'backgroundColor',
  'backgroundRadius',
  'textAlign',
  'verticalAlign',
  'lineHeight',
  'letterSpacing',
  'textPadding',
  'textShadow',
  'stroke',
  'transform',
] as const

function readEndpoint(): string {
  try {
    return window.localStorage.getItem(ENDPOINT_STORAGE_KEY) ?? ''
  } catch (error) {
    logger.warn('Could not read the Transcriber.Ai endpoint from local storage.', error)
    return ''
  }
}

function readPresetList<T>(key: string, parse: (value: unknown) => T): T[] {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return []
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) throw new Error('Stored preset list is not an array.')
    return value.flatMap((entry) => {
      try {
        return [parse(entry)]
      } catch (error) {
        logger.warn(`Ignoring an invalid stored preset in ${key}.`, error)
        return []
      }
    })
  } catch (error) {
    logger.warn(`Could not read imported presets from ${key}.`, error)
    return []
  }
}

function parseStoredTextPreset(value: unknown): PortableTextStylePreset {
  const preset = parseTextStylePresetPack(value)[0]
  if (!preset) throw new Error('Stored text style preset is empty.')
  return preset
}

function persistPresetList(key: string, presets: readonly unknown[]): void {
  window.localStorage.setItem(key, JSON.stringify(presets))
}

function saveJsonFile(fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  void downloadBlobForWebOrAndroid(blob, fileName)
}

function fileStem(fileName: string): string {
  return (
    fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[^\w-]+/g, '-')
      .replace(/^-|-$/g, '') || 'preset'
  )
}

function getTranscribeUrl(endpoint: string): string {
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    throw new Error('Enter a valid local HTTP endpoint URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The Transcriber.Ai endpoint must use HTTP or HTTPS.')
  }
  if (!url.pathname.replace(/\/+$/, '').endsWith('/transcribe')) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/transcribe`
  }
  return url.toString()
}

async function checkTranscriberConnection(endpoint: string): Promise<boolean> {
  const trimmed = endpoint.trim()
  if (!trimmed) return false
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

  for (const path of ['/health', '/']) {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 2500)
    try {
      const response = await fetch(new URL(path, url.origin), {
        method: 'GET',
        signal: controller.signal,
      })
      if (response.status < 500) return true
    } catch {
      // Try next probe.
    } finally {
      window.clearTimeout(timer)
    }
  }
  return false
}

function selectedStyleFromItem(item: TimelineItem): PortableTextStylePreset | null {
  if (item.type !== 'text' && item.type !== 'subtitle') return null
  const style = Object.fromEntries(
    TEXT_STYLE_FIELDS.flatMap((field) => {
      const value = item[field]
      return value === undefined ? [] : [[field, value]]
    }),
  )
  const textMotion = item.type === 'text' ? item.textMotion : undefined
  return {
    name: item.label || 'Text style',
    style,
    ...(textMotion && { textMotion }),
  }
}

function makeAnimationPreset(item: TimelineItem): AnimationPreset | undefined {
  const captured = captureAnimationFromItem(
    item,
    useKeyframesStore.getState().keyframesByItemId[item.id],
  )
  if (!captured) return undefined
  return {
    ...captured,
    id: crypto.randomUUID(),
    name: item.label || 'Animation',
    createdAt: Date.now(),
  }
}

function encodeAudioBufferSliceToWav(
  audioBuffer: AudioBuffer,
  keepRanges: ReadonlyArray<{ startSample: number; endSample: number }>,
): Blob {
  const numChannels = audioBuffer.numberOfChannels
  const sampleRate = audioBuffer.sampleRate
  const fadeSamples = Math.min(Math.round(sampleRate * 0.012), 512)
  const totalSamples = keepRanges.reduce(
    (sum, range) => sum + Math.max(0, range.endSample - range.startSample),
    0,
  )

  const dataByteLength = totalSamples * numChannels * 2
  const buffer = new ArrayBuffer(44 + dataByteLength)
  const view = new DataView(buffer)

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i))
    }
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataByteLength, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * numChannels * 2, true)
  view.setUint16(32, numChannels * 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataByteLength, true)

  const channels = Array.from({ length: numChannels }, (_, index) =>
    audioBuffer.getChannelData(index),
  )

  let offset = 44
  for (const range of keepRanges) {
    const length = range.endSample - range.startSample
    for (let localIdx = 0; localIdx < length; localIdx += 1) {
      const sampleIdx = range.startSample + localIdx
      let gain = 1
      if (localIdx < fadeSamples) {
        gain = localIdx / fadeSamples
      } else if (length - 1 - localIdx < fadeSamples) {
        gain = (length - 1 - localIdx) / fadeSamples
      }

      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = Math.max(-1, Math.min(1, (channels[ch]?.[sampleIdx] ?? 0) * gain))
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
        offset += 2
      }
    }
  }

  return new Blob([buffer], { type: 'audio/wav' })
}

function detectKeepRangesWithoutLongSilence(
  audioBuffer: AudioBuffer,
  minSilenceSeconds = MIN_SILENCE_GAP_SECONDS,
): Array<{ startSample: number; endSample: number }> {
  const sampleRate = audioBuffer.sampleRate
  const totalSamples = audioBuffer.length
  const windowSamples = Math.max(1, Math.round(sampleRate * 0.02))
  const padSamples = Math.round(sampleRate * 0.05)
  const minSilenceSamples = Math.round(sampleRate * minSilenceSeconds)
  const numChannels = audioBuffer.numberOfChannels
  const channelData = Array.from({ length: numChannels }, (_, ch) =>
    audioBuffer.getChannelData(ch),
  )

  const silentRuns: Array<{ start: number; end: number }> = []
  let silentStart: number | null = null

  for (let start = 0; start < totalSamples; start += windowSamples) {
    const end = Math.min(totalSamples, start + windowSamples)
    let sumSq = 0
    let count = 0
    for (let ch = 0; ch < numChannels; ch += 1) {
      const data = channelData[ch]!
      for (let i = start; i < end; i += 1) {
        const v = data[i] ?? 0
        sumSq += v * v
        count += 1
      }
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0
    const isSilent = rms < SILENCE_RMS_THRESHOLD

    if (isSilent && silentStart === null) {
      silentStart = start
    } else if (!isSilent && silentStart !== null) {
      if (start - silentStart >= minSilenceSamples) {
        silentRuns.push({ start: silentStart, end: start })
      }
      silentStart = null
    }
  }

  if (silentStart !== null && totalSamples - silentStart >= minSilenceSamples) {
    silentRuns.push({ start: silentStart, end: totalSamples })
  }

  if (silentRuns.length === 0) {
    return [{ startSample: 0, endSample: totalSamples }]
  }

  const keepRanges: Array<{ startSample: number; endSample: number }> = []
  let cursor = 0

  for (const run of silentRuns) {
    const cutStart = Math.min(totalSamples, run.start + padSamples)
    const cutEnd = Math.max(0, run.end - padSamples)
    if (cutEnd <= cutStart) continue

    if (cutStart > cursor) {
      keepRanges.push({ startSample: cursor, endSample: cutStart })
    }
    cursor = Math.max(cursor, cutEnd)
  }

  if (cursor < totalSamples) {
    keepRanges.push({ startSample: cursor, endSample: totalSamples })
  }

  return keepRanges.filter((range) => range.endSample - range.startSample > Math.round(sampleRate * 0.04))
}

function ConnectionBadge({
  label,
  connected,
}: {
  label: string
  connected: boolean
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
        connected
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
      }`}
    >
      {connected ? <Wifi className="h-2.5 w-2.5" /> : <WifiOff className="h-2.5 w-2.5" />}
      <span>
        {label}: {connected ? 'Connected' : 'Offline - File Mode'}
      </span>
    </span>
  )
}

function CaptionStyleFileInput({
  onLoad,
}: {
  onLoad: (presets: PortableTextStylePreset[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={async (event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          try {
            onLoad(parseTextStylePresetPack(JSON.parse(await file.text()) as unknown))
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not import text styles.')
          }
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        onClick={() => inputRef.current?.click()}
      >
        <FileUp className="h-3.5 w-3.5" />
        Import styles
      </Button>
    </>
  )
}

function EffectPresetFileInput({ onLoad }: { onLoad: (preset: PortableEffectPreset) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={async (event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          try {
            onLoad(parseEffectPresetFile(JSON.parse(await file.text()) as unknown))
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not import effect preset.')
          }
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        onClick={() => inputRef.current?.click()}
      >
        <FileUp className="h-3.5 w-3.5" />
        Import effects
      </Button>
    </>
  )
}

function TransitionPresetFileInput({
  onLoad,
}: {
  onLoad: (preset: PortableTransitionPreset) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={async (event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          try {
            onLoad(parseTransitionPresetFile(JSON.parse(await file.text()) as unknown))
          } catch (error) {
            toast.error(
              error instanceof Error ? error.message : 'Could not import transition preset.',
            )
          }
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        onClick={() => inputRef.current?.click()}
      >
        <FileUp className="h-3.5 w-3.5" />
        Import transition
      </Button>
    </>
  )
}

export function TranscriberAiCaptionsPanel() {
  const captionsInputRef = useRef<HTMLInputElement>(null)
  const previewPlaybackRef = useRef<KokoroPreviewPlayback | null>(null)

  const [endpoint, setEndpoint] = useState(readEndpoint)
  const [transcriberConnected, setTranscriberConnected] = useState(false)
  const [kokoroConnected, setKokoroConnected] = useState(false)
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false)
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [isTrimmingSilence, setIsTrimmingSilence] = useState(false)
  const [intervalMode, setIntervalMode] = useState<CaptionIntervalMode>('two-second')
  const [latestCaptions, setLatestCaptions] = useState<TranscriberCaption[]>([])

  const [isVoiceoverGenerating, setIsVoiceoverGenerating] = useState(false)
  const [isVoiceoverPreviewing, setIsVoiceoverPreviewing] = useState(false)
  const [lastVoiceoverFile, setLastVoiceoverFile] = useState<File | null>(null)

  const [textPresets, setTextPresets] = useState(() =>
    readPresetList(TEXT_PRESETS_STORAGE_KEY, parseStoredTextPreset),
  )
  const [effectPresets, setEffectPresets] = useState(() =>
    readPresetList(EFFECT_PRESETS_STORAGE_KEY, parseEffectPresetFile),
  )
  const [transitionPresets, setTransitionPresets] = useState(() =>
    readPresetList(TRANSITION_PRESETS_STORAGE_KEY, parseTransitionPresetFile),
  )
  const [captionCount, setCaptionCount] = useState<number | null>(null)

  const kokoroEndpoint = useKokoroVoiceoverStore((state) => state.endpoint)
  const kokoroVoice = useKokoroVoiceoverStore((state) => state.voice)
  const kokoroCustomVoice = useKokoroVoiceoverStore((state) => state.customVoice)
  const kokoroLanguage = useKokoroVoiceoverStore((state) => state.language)
  const kokoroGender = useKokoroVoiceoverStore((state) => state.gender)
  const kokoroTune = useKokoroVoiceoverStore((state) => state.tune)
  const kokoroVoiceBlend = useKokoroVoiceoverStore((state) => state.voiceBlend)
  const kokoroSpeed = useKokoroVoiceoverStore((state) => state.speed)
  const kokoroSimilarity = useKokoroVoiceoverStore((state) => state.similarity)
  const kokoroStability = useKokoroVoiceoverStore((state) => state.stability)
  const kokoroScript = useKokoroVoiceoverStore((state) => state.script)
  const lastGeneratedDuration = useKokoroVoiceoverStore((state) => state.lastGeneratedDuration)

  const setKokoroEndpoint = useKokoroVoiceoverStore((state) => state.setEndpoint)
  const setKokoroVoice = useKokoroVoiceoverStore((state) => state.setVoice)
  const setKokoroCustomVoice = useKokoroVoiceoverStore((state) => state.setCustomVoice)
  const setKokoroLanguage = useKokoroVoiceoverStore((state) => state.setLanguage)
  const setKokoroGender = useKokoroVoiceoverStore((state) => state.setGender)
  const setKokoroTune = useKokoroVoiceoverStore((state) => state.setTune)
  const setKokoroVoiceBlend = useKokoroVoiceoverStore((state) => state.setVoiceBlend)
  const setKokoroSpeed = useKokoroVoiceoverStore((state) => state.setSpeed)
  const setKokoroSimilarity = useKokoroVoiceoverStore((state) => state.setSimilarity)
  const setKokoroStability = useKokoroVoiceoverStore((state) => state.setStability)
  const setKokoroScript = useKokoroVoiceoverStore((state) => state.setScript)
  const setLastGeneratedDuration = useKokoroVoiceoverStore(
    (state) => state.setLastGeneratedDuration,
  )

  const items = useItemsStore((state) => state.items)
  const selectedIds = useSelectionStore((state) => state.selectedItemIds)
  const selectedTransitionId = useSelectionStore((state) => state.selectedTransitionId)
  const selectedTransition = useTransitionsStore((state) =>
    state.transitions.find((transition) => transition.id === selectedTransitionId),
  )
  const selectedItems = useMemo(() => {
    const selected = new Set(selectedIds)
    return items.filter((item) => selected.has(item.id))
  }, [items, selectedIds])
  const selectedItem = selectedItems[0]
  const selectedMediaClip = selectedItems.find(
    (item) => (item.type === 'video' || item.type === 'audio') && item.mediaId,
  )

  const filteredKokoroVoices = useMemo(
    () => getFilteredKokoroVoiceOptions(kokoroLanguage, kokoroGender),
    [kokoroLanguage, kokoroGender],
  )

  const refreshConnectionStatuses = useCallback(async () => {
    setIsRefreshingStatus(true)
    try {
      const [transcriberOk, kokoroOk] = await Promise.all([
        checkTranscriberConnection(endpoint),
        checkKokoroServerConnection(kokoroEndpoint),
      ])
      setTranscriberConnected(transcriberOk)
      setKokoroConnected(kokoroOk)
    } finally {
      setIsRefreshingStatus(false)
    }
  }, [endpoint, kokoroEndpoint])

  useEffect(() => {
    void refreshConnectionStatuses()
  }, [refreshConnectionStatuses])

  useEffect(() => {
    return () => {
      previewPlaybackRef.current?.stop()
      previewPlaybackRef.current = null
    }
  }, [])

  const importCaptions = useCallback(
    (
      captions: readonly TranscriberCaption[],
      sourceName: string,
      applyIntervalSlicing = true,
    ) => {
      const slicedCaptions = applyIntervalSlicing
        ? sliceCaptionsByIntervalMode(captions, intervalMode)
        : [...captions]

      const { fps } = useTimelineSettingsStore.getState()
      const project = useProjectStore.getState().currentProject
      const canvasWidth = project?.metadata.width ?? 1920
      const canvasHeight = project?.metadata.height ?? 1080
      const currentTracks = useItemsStore.getState().tracks
      const captionTrack = {
        ...buildCaptionTrack(currentTracks),
        id: `track-captions-${crypto.randomUUID()}`,
      }
      const captionItems = buildTranscriberCaptionItems({
        captions: slicedCaptions,
        trackId: captionTrack.id,
        fps,
        canvasWidth,
        canvasHeight,
      })
      if (captionItems.length === 0) {
        toast.error('No valid caption segments were found.')
        return
      }
      addItemsOnNewTracks(captionItems, [...currentTracks, captionTrack])
      useSelectionStore.getState().setActiveTrack(captionTrack.id)
      useSelectionStore.getState().selectItems(captionItems.map((item) => item.id))
      setLatestCaptions(slicedCaptions)
      setCaptionCount(captionItems.length)
      toast.success(`${captionItems.length} captions imported from ${sourceName}.`)
    },
    [intervalMode],
  )

  const handleCaptionFile = async (file: File) => {
    try {
      const result = parseTranscriberCaptionFile(file.name, await file.text())
      importCaptions(result.captions, file.name, true)
      if (result.warnings.length > 0) {
        toast.warning(`${result.warnings.length} caption entries were skipped or need review.`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not import captions.')
    }
  }

  const transcribeClipViaEndpoint = async (
    clip: TimelineItem & { mediaId?: string },
  ): Promise<TranscriberCaption[]> => {
    if (!clip.mediaId) {
      throw new Error('The selected clip has no linked media file.')
    }
    const url = getTranscribeUrl(endpoint)
    const { mediaLibraryService } = await importMediaLibraryService()
    const blob = await mediaLibraryService.getMediaFile(clip.mediaId)
    if (!blob) throw new Error('The selected media file is unavailable.')

    const form = new FormData()
    const sourceName =
      useMediaLibraryStore
        .getState()
        .mediaItems.find((media) => media.id === clip.mediaId)?.fileName ??
      clip.label ??
      'media'
    form.append(
      'file',
      new File([blob], sourceName, {
        type: blob.type || 'application/octet-stream',
      }),
    )
    const response = await fetch(url, { method: 'POST', body: form })
    if (!response.ok) {
      throw new Error(`Transcriber.Ai returned HTTP ${response.status}.`)
    }
    const result = parseTranscriberCaptionJson((await response.json()) as unknown)
    if (result.captions.length === 0) {
      throw new Error(result.warnings[0] ?? 'The endpoint returned no valid caption segments.')
    }
    if (result.warnings.length > 0) {
      toast.warning(`${result.warnings.length} caption entries were skipped or need review.`)
    }
    return result.captions
  }

  const transcribeSelectedMedia = async () => {
    if (!selectedMediaClip?.mediaId) {
      toast.error('Select a video or audio clip first.')
      return
    }
    setIsTranscribing(true)
    try {
      const captions = await transcribeClipViaEndpoint(selectedMediaClip)
      setTranscriberConnected(true)
      importCaptions(captions, 'Transcriber.Ai', true)
    } catch (error) {
      setTranscriberConnected(false)
      toast.error(error instanceof Error ? error.message : 'Transcription failed.')
    } finally {
      setIsTranscribing(false)
    }
  }

  const handleAutoCaptionVoiceover = async () => {
    const { fps } = useTimelineSettingsStore.getState()
    const allItems = useItemsStore.getState().items
    const targetAudioClip =
      selectedItems.find((item) => item.type === 'audio' || item.type === 'video') ??
      [...allItems].reverse().find((item) => item.type === 'audio')

    setIsTranscribing(true)
    try {
      if (targetAudioClip?.mediaId && endpoint.trim()) {
        try {
          const captions = await transcribeClipViaEndpoint(targetAudioClip)
          setTranscriberConnected(true)
          const clipOffsetSeconds = Math.max(0, targetAudioClip.from / fps)
          const offsetCaptions = captions.map((caption) => ({
            ...caption,
            start: caption.start + clipOffsetSeconds,
            end: caption.end + clipOffsetSeconds,
          }))
          importCaptions(offsetCaptions, 'Voiceover Auto-Transcribe', true)
          return
        } catch {
          setTranscriberConnected(false)
        }
      }

      const scriptText = kokoroScript.trim()
      if (!scriptText) {
        toast.error(
          'Enter a voiceover script in Kokoro Voiceover or connect Transcriber.Ai to auto-caption.',
        )
        return
      }

      const clipDurationSec = targetAudioClip
        ? Math.max(2, targetAudioClip.durationInFrames / fps)
        : (lastGeneratedDuration ?? 0)
      const clipOffsetSec = targetAudioClip ? Math.max(0, targetAudioClip.from / fps) : 0
      const sliced = createTranscriptCaptionsFromText(
        scriptText,
        clipDurationSec,
        clipOffsetSec,
        intervalMode,
      )
      if (sliced.length === 0) {
        toast.error('Could not generate captions from the current voiceover script.')
        return
      }
      importCaptions(sliced, 'Kokoro Voiceover', false)
    } finally {
      setIsTranscribing(false)
    }
  }

  const handleDownloadSrt = async () => {
    const { fps } = useTimelineSettingsStore.getState()
    const timelineCaptions: TranscriberCaption[] = useItemsStore
      .getState()
      .items.flatMap((item, index) => {
        if (item.type === 'text' && item.textRole === 'caption') {
          return [
            {
              id: item.id,
              start: Math.max(0, item.from / fps),
              end: Math.max((item.from + item.durationInFrames) / fps, item.from / fps + 0.05),
              text: item.text,
            },
          ]
        }
        if (item.type === 'subtitle') {
          const baseStart = item.from / fps
          return item.cues.map((cue, cueIndex) => ({
            id: cue.id || `sub-${index}-${cueIndex}`,
            start: Math.max(0, baseStart + cue.startSeconds),
            end: Math.max(baseStart + cue.startSeconds + 0.05, baseStart + cue.endSeconds),
            text: cue.text,
          }))
        }
        return []
      })

    const sourceCaptions =
      timelineCaptions.length > 0 ? timelineCaptions : latestCaptions
    if (sourceCaptions.length === 0) {
      toast.error('Import or generate captions before downloading an .srt file.')
      return
    }

    const srtContent = serializeTranscriberCaptionsToSrt(sourceCaptions)
    const blob = new Blob([`\uFEFF${srtContent}`], { type: 'application/x-subrip;charset=utf-8' })
    try {
      await downloadBlobForWebOrAndroid(blob, `flowcut-captions-${Date.now()}.srt`)
      toast.success('Downloaded .srt captions file.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to download .srt file.')
    }
  }

  const handleTrimSilenceGaps = async () => {
    const projectId = useProjectStore.getState().currentProject?.id ?? null
    if (!projectId) {
      toast.error('Open a project before trimming audio silence gaps.')
      return
    }

    const { fps } = useTimelineSettingsStore.getState()
    const allItems = useItemsStore.getState().items
    const selectedAudio = selectedItems.filter((item): item is AudioItem => item.type === 'audio')
    const targetAudioItems =
      selectedAudio.length > 0
        ? selectedAudio
        : allItems.filter((item): item is AudioItem => item.type === 'audio')

    if (targetAudioItems.length === 0) {
      toast.error('No audio clips found on audio tracks.')
      return
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) {
      toast.error('Web Audio API is unavailable for silence detection.')
      return
    }

    setIsTrimmingSilence(true)
    const audioContext = new AudioCtx()
    let trimmedClipsCount = 0
    let closedGapsCount = 0

    try {
      const { mediaLibraryService } = await importMediaLibraryService()

      for (const item of targetAudioItems) {
        let arrayBuffer: ArrayBuffer | null = null
        if (item.mediaId) {
          const blob = await mediaLibraryService.getMediaFile(item.mediaId)
          if (blob) {
            arrayBuffer = await blob.arrayBuffer()
          }
        }
        if (!arrayBuffer && item.src) {
          const response = await fetch(item.src)
          if (response.ok) {
            arrayBuffer = await response.arrayBuffer()
          }
        }
        if (!arrayBuffer) continue

        const decoded = await audioContext.decodeAudioData(arrayBuffer.slice(0))
        const keepRanges = detectKeepRangesWithoutLongSilence(decoded, MIN_SILENCE_GAP_SECONDS)
        const keptSamples = keepRanges.reduce(
          (sum, range) => sum + (range.endSample - range.startSample),
          0,
        )
        const removedSeconds = (decoded.length - keptSamples) / decoded.sampleRate
        if (removedSeconds <= 0.1 || keptSamples <= 0) {
          continue
        }

        const trimmedWav = encodeAudioBufferSliceToWav(decoded, keepRanges)
        const trimmedFile = new File(
          [trimmedWav],
          `${fileStem(item.label || 'audio')}-trimmed-${Date.now()}.wav`,
          { type: 'audio/wav' },
        )
        const media = await mediaLibraryService.importGeneratedAudio(trimmedFile, projectId, {
          tags: ['silence-trimmed'],
        })
        const objectUrl = URL.createObjectURL(trimmedFile)
        const newDurationSec = keptSamples / decoded.sampleRate
        const newDurationFrames = Math.max(1, Math.round(newDurationSec * fps))
        const sourceFps = item.sourceFps ?? fps
        const newSourceFrames = Math.max(1, Math.round(newDurationSec * sourceFps))

        updateItem(item.id, {
          mediaId: media.id,
          src: objectUrl,
          durationInFrames: newDurationFrames,
          sourceStart: 0,
          sourceEnd: newSourceFrames,
          sourceDuration: newSourceFrames,
          sourceFps,
          waveformData: undefined,
        })
        trimmedClipsCount += 1
      }

      const minGapFrames = Math.round(MIN_SILENCE_GAP_SECONDS * fps)
      const breathFrames = Math.round(0.08 * fps)
      const updatedItems = useItemsStore.getState().items
      const byTrack = new Map<string, AudioItem[]>()
      for (const item of updatedItems) {
        if (item.type !== 'audio') continue
        const list = byTrack.get(item.trackId) ?? []
        list.push(item)
        byTrack.set(item.trackId, list)
      }

      for (const trackItems of byTrack.values()) {
        const sorted = [...trackItems].sort((a, b) => a.from - b.from)
        let cursorEnd = 0
        for (const [idx, clip] of sorted.entries()) {
          if (idx === 0) {
            cursorEnd = clip.from + clip.durationInFrames
            continue
          }
          const gap = clip.from - cursorEnd
          if (gap > minGapFrames) {
            const nextFrom = cursorEnd + breathFrames
            updateItem(clip.id, { from: nextFrom })
            cursorEnd = nextFrom + clip.durationInFrames
            closedGapsCount += 1
          } else {
            cursorEnd = Math.max(cursorEnd, clip.from + clip.durationInFrames)
          }
        }
      }

      await useMediaLibraryStore.getState().loadMediaItems()

      if (trimmedClipsCount === 0 && closedGapsCount === 0) {
        toast.info('No silence gaps greater than 0.4s were detected.')
      } else {
        toast.success(
          `Trimmed silence >0.4s in ${trimmedClipsCount} clip(s) and closed ${closedGapsCount} track gap(s).`,
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to trim silence gaps.')
    } finally {
      await audioContext.close().catch(() => undefined)
      setIsTrimmingSilence(false)
    }
  }

  const handleKokoroLanguageChange = (nextLang: KokoroVoiceLanguage) => {
    setKokoroLanguage(nextLang)
    const matching = getFilteredKokoroVoiceOptions(nextLang, kokoroGender)
    if (matching[0]) {
      setKokoroVoice(matching[0].value)
    }
  }

  const handleKokoroGenderChange = (nextGender: KokoroVoiceGender) => {
    setKokoroGender(nextGender)
    const matching = getFilteredKokoroVoiceOptions(kokoroLanguage, nextGender)
    if (matching[0]) {
      setKokoroVoice(matching[0].value)
    }
  }

  const handlePreviewVoice = async () => {
    if (isVoiceoverPreviewing && previewPlaybackRef.current) {
      previewPlaybackRef.current.stop()
      previewPlaybackRef.current = null
      setIsVoiceoverPreviewing(false)
      return
    }

    setIsVoiceoverPreviewing(true)
    try {
      const playback = await previewKokoroVoice({
        endpoint: kokoroEndpoint,
        voice: kokoroVoice,
        customVoice: kokoroCustomVoice,
        voiceBlend: kokoroVoiceBlend,
        language: kokoroLanguage,
        tune: kokoroTune,
        speed: kokoroSpeed,
        similarity: kokoroSimilarity,
        stability: kokoroStability,
        text: kokoroScript.trim() || undefined,
      })
      previewPlaybackRef.current = playback
      setKokoroConnected(playback.mode === 'kokoro')
      if (playback.mode === 'speech-synthesis') {
        toast.info('Kokoro server offline — playing offline browser speech preview.')
      }
      await playback.finished
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Voice preview failed.')
    } finally {
      previewPlaybackRef.current = null
      setIsVoiceoverPreviewing(false)
    }
  }

  const handleGenerateVoiceover = async () => {
    const projectId = useProjectStore.getState().currentProject?.id ?? null
    if (!projectId) {
      toast.error('Open a project before generating a voiceover.')
      return
    }
    const text = kokoroScript.trim()
    if (!text) {
      toast.error('Enter a script to generate a Kokoro voiceover.')
      return
    }

    setIsVoiceoverGenerating(true)
    try {
      const file = await generateKokoroVoiceover({
        endpoint: kokoroEndpoint,
        text,
        voice: kokoroVoice,
        customVoice: kokoroCustomVoice,
        voiceBlend: kokoroVoiceBlend,
        language: kokoroLanguage,
        tune: kokoroTune,
        speed: kokoroSpeed,
        similarity: kokoroSimilarity,
        stability: kokoroStability,
      })
      setKokoroConnected(true)
      setLastVoiceoverFile(file)

      const { mediaLibraryService } = await importMediaLibraryService()
      const media = await mediaLibraryService.importGeneratedAudio(file, projectId, {
        tags: ['voiceover', 'kokoro'],
      })
      await useMediaLibraryStore.getState().loadMediaItems()

      const objectUrl = URL.createObjectURL(file)
      const { fps } = useTimelineSettingsStore.getState()
      const insertionFrame = usePlaybackStore.getState().currentFrame
      const durationSeconds = await new Promise<number>((resolve) => {
        const audio = new Audio(objectUrl)
        audio.onloadedmetadata = () =>
          resolve(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 4)
        audio.onerror = () => resolve(media.duration > 0 ? media.duration : 4)
      })
      setLastGeneratedDuration(durationSeconds)

      const currentTracks = useItemsStore.getState().tracks
      const maxOrder = currentTracks.reduce((highest, track) => Math.max(highest, track.order), -1)
      const audioTrack: TimelineTrack = {
        id: `track-voiceover-${crypto.randomUUID()}`,
        name: 'Kokoro Voiceover',
        kind: 'audio',
        height: 72,
        locked: false,
        syncLock: true,
        visible: true,
        muted: false,
        solo: false,
        volume: 0,
        order: maxOrder + 1,
        items: [],
      }
      const durationInFrames = Math.max(1, Math.round(durationSeconds * fps))
      const audioItem: AudioItem = {
        id: crypto.randomUUID(),
        type: 'audio',
        trackId: audioTrack.id,
        from: insertionFrame,
        durationInFrames,
        label: media.fileName,
        mediaId: media.id,
        src: objectUrl,
        sourceStart: 0,
        sourceEnd: durationInFrames,
        sourceDuration: durationInFrames,
        sourceFps: fps,
        speed: 1,
      }
      addItemsOnNewTracks([audioItem], [...currentTracks, audioTrack])
      useSelectionStore.getState().setActiveTrack(audioTrack.id)
      useSelectionStore.getState().selectItems([audioItem.id])
      toast.success('Kokoro voiceover generated and added to timeline.')
    } catch (error) {
      setKokoroConnected(false)
      toast.error(error instanceof Error ? error.message : 'Failed to generate Kokoro voiceover.')
    } finally {
      setIsVoiceoverGenerating(false)
    }
  }

  const handleDownloadVoiceover = async () => {
    if (lastVoiceoverFile) {
      await downloadVoiceoverFile(lastVoiceoverFile, lastVoiceoverFile.name)
      toast.success('Voiceover file download started.')
      return
    }

    const selectedAudio = selectedItems.find(
      (item): item is AudioItem => item.type === 'audio' && Boolean(item.mediaId || item.src),
    )
    if (!selectedAudio) {
      toast.error('Generate a voiceover or select an audio clip to download.')
      return
    }

    try {
      let blob: Blob | null = null
      if (selectedAudio.mediaId) {
        const { mediaLibraryService } = await importMediaLibraryService()
        blob = await mediaLibraryService.getMediaFile(selectedAudio.mediaId)
      }
      if (!blob && selectedAudio.src) {
        const response = await fetch(selectedAudio.src)
        if (response.ok) blob = await response.blob()
      }
      if (!blob) {
        toast.error('Audio file is unavailable for download.')
        return
      }
      await downloadVoiceoverFile(blob, selectedAudio.label || `kokoro-voiceover-${Date.now()}.wav`)
      toast.success('Voice file download started.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to download voice file.')
    }
  }

  const applyTextStyle = (preset: PortableTextStylePreset) => {
    const captionItems = useItemsStore
      .getState()
      .items.filter(
        (item) => item.type === 'subtitle' || (item.type === 'text' && item.textRole === 'caption'),
      )
    if (captionItems.length === 0) {
      toast.error('Import captions before applying a style pack.')
      return
    }
    for (const item of captionItems) {
      updateItem(
        item.id,
        item.type === 'text' ? { ...preset.style, textMotion: preset.textMotion } : preset.style,
      )
    }
    toast.success(`Applied "${preset.name}" to ${captionItems.length} captions.`)
  }

  const applyEffects = (effectPreset: PortableEffectPreset) => {
    const targets = selectedItems.filter((item) => item.type !== 'audio')
    if (targets.length === 0) {
      toast.error('Select a visual layer to apply this preset.')
      return
    }

    if (effectPreset.effects.length > 0) {
      addEffects(
        targets.map((item) => ({
          itemId: item.id,
          effects: effectPreset.effects.map((effect) => ({
            ...effect,
            params: { ...effect.params },
          })),
        })),
      )
    }
    if (effectPreset.animation) {
      for (const item of targets) {
        if (item.type !== effectPreset.animation.sourceItemType) continue
        applyAnimationPreset(item.id, { ...effectPreset.animation, id: crypto.randomUUID() }, 0, {
          retime: true,
        })
      }
    }
    toast.success(`Applied "${effectPreset.name}" to ${targets.length} selected layers.`)
  }

  const exportTextStyle = () => {
    if (!selectedItem) {
      toast.error('Select a text or caption layer to export its style.')
      return
    }
    const preset = selectedStyleFromItem(selectedItem)
    if (!preset) {
      toast.error('Select a text or caption layer to export its style.')
      return
    }
    saveJsonFile(`${fileStem(preset.name)}.json`, {
      type: 'freecut-text-style-pack',
      version: 1,
      presets: [preset],
    })
  }

  const exportEffectPreset = () => {
    if (!selectedItem || selectedItem.type === 'audio') {
      toast.error('Select a visual layer to export effects or keyframes.')
      return
    }
    const animation = makeAnimationPreset(selectedItem)
    const effects = selectedItem.effects?.map((entry) => entry.effect) ?? []
    if (!animation && effects.length === 0) {
      toast.error('The selected layer has no effects or animation to export.')
      return
    }
    saveJsonFile(`${fileStem(selectedItem.label || 'effect-preset')}.json`, {
      type: 'freecut-effect-preset',
      version: 1,
      name: selectedItem.label || 'Effect preset',
      effects,
      ...(animation && { animation }),
    })
  }

  const exportTransitionPreset = () => {
    if (!selectedTransition) {
      toast.error('Select a timeline transition to export its preset.')
      return
    }
    const name = selectedTransition.presentation
    saveJsonFile(`${fileStem(name)}-transition.json`, {
      type: 'freecut-transition-preset',
      version: 1,
      name,
      transition: {
        presentation: selectedTransition.presentation,
        timing: selectedTransition.timing,
        ...(selectedTransition.direction && { direction: selectedTransition.direction }),
        ...(selectedTransition.alignment !== undefined && {
          alignment: selectedTransition.alignment,
        }),
        ...(selectedTransition.bezierPoints && {
          bezierPoints: selectedTransition.bezierPoints,
        }),
        ...(selectedTransition.properties && { properties: selectedTransition.properties }),
      },
    })
  }

  const applyTransitionStyle = (transitionPreset: PortableTransitionPreset) => {
    if (!selectedTransitionId || !selectedTransition) {
      toast.error('Select a timeline transition to apply this preset.')
      return
    }
    const definition = transitionRegistry.getDefinition(transitionPreset.transition.presentation)
    if (!definition) {
      toast.error(`Unknown transition "${transitionPreset.transition.presentation}".`)
      return
    }
    if (!definition.supportedTimings.includes(transitionPreset.transition.timing)) {
      toast.error(`"${transitionPreset.name}" uses unsupported timing for this transition.`)
      return
    }
    if (
      transitionPreset.transition.direction &&
      !definition.directions?.includes(transitionPreset.transition.direction)
    ) {
      toast.error(`"${transitionPreset.name}" uses an unsupported direction for this transition.`)
      return
    }
    updateTransition(selectedTransitionId, transitionPreset.transition)
    toast.success(`Applied "${transitionPreset.name}" to the selected transition.`)
  }

  return (
    <section className="shrink-0 space-y-3 border-b border-border p-3">
      <input
        ref={captionsInputRef}
        type="file"
        accept=".srt,.vtt,.json,application/json,text/vtt"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void handleCaptionFile(file)
        }}
      />

      <div className="flex items-center gap-2">
        <Captions className="h-4 w-4 text-primary" />
        <h2 className="min-w-0 flex-1 text-sm font-semibold">Transcriber.Ai & Kokoro Studio</h2>
        {captionCount !== null && (
          <span className="text-[10px] text-muted-foreground">{captionCount} added</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1.5"
          onClick={() => void refreshConnectionStatuses()}
          disabled={isRefreshingStatus}
          title="Refresh local server connection status"
        >
          <RefreshCw className={`h-3 w-3 ${isRefreshingStatus ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <ConnectionBadge label="Transcriber.Ai" connected={transcriberConnected} />
        <ConnectionBadge label="Kokoro" connected={kokoroConnected} />
      </div>

      <details className="rounded border border-border/70 px-2.5 py-2" open>
        <summary className="cursor-pointer text-xs font-medium">
          Kokoro Voiceover (EN / HI / GU)
        </summary>
        <div className="mt-2 space-y-2.5">
          <div className="grid grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <Label className="text-[11px]">Language</Label>
              <Select
                value={kokoroLanguage}
                onValueChange={(value) =>
                  handleKokoroLanguageChange(value as KokoroVoiceLanguage)
                }
                disabled={isVoiceoverGenerating}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KOKORO_VOICE_LANGUAGE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value} className="text-xs">
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Gender</Label>
              <Select
                value={kokoroGender}
                onValueChange={(value) => handleKokoroGenderChange(value as KokoroVoiceGender)}
                disabled={isVoiceoverGenerating}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KOKORO_VOICE_GENDER_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value} className="text-xs">
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-[11px]">Voice</Label>
            <Select
              value={kokoroVoice}
              onValueChange={setKokoroVoice}
              disabled={isVoiceoverGenerating}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {filteredKokoroVoices.map((option) => (
                  <SelectItem key={option.value} value={option.value} className="text-xs">
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label className="text-[11px]">Voice Tune / Delivery Style</Label>
            <Select
              value={kokoroTune}
              onValueChange={(value) => setKokoroTune(value as KokoroVoiceTune)}
              disabled={isVoiceoverGenerating}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KOKORO_VOICE_TUNE_PRESETS.map((preset) => (
                  <SelectItem key={preset.id} value={preset.id} className="text-xs">
                    {preset.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <Input
              aria-label="Custom Kokoro Voice ID"
              value={kokoroCustomVoice}
              onChange={(event) => setKokoroCustomVoice(event.currentTarget.value)}
              placeholder="Custom ID (e.g. gm_default)"
              className="h-8 text-xs"
              disabled={isVoiceoverGenerating}
            />
            <Input
              aria-label="Kokoro Voice Blend"
              value={kokoroVoiceBlend}
              onChange={(event) => setKokoroVoiceBlend(event.currentTarget.value)}
              placeholder="am_adam:0.7,am_michael:0.3"
              className="h-8 text-xs"
              disabled={isVoiceoverGenerating}
            />
          </div>

          <SliderInput
            label="Speed"
            value={kokoroSpeed}
            onChange={setKokoroSpeed}
            min={KOKORO_VOICEOVER_SPEED_RANGE.min}
            max={KOKORO_VOICEOVER_SPEED_RANGE.max}
            step={0.05}
            unit="x"
            disabled={isVoiceoverGenerating}
          />

          <div className="grid grid-cols-2 gap-2">
            <SliderInput
              label="Similarity"
              value={kokoroSimilarity}
              onChange={setKokoroSimilarity}
              min={KOKORO_VOICEOVER_SIMILARITY_RANGE.min}
              max={KOKORO_VOICEOVER_SIMILARITY_RANGE.max}
              step={0.05}
              disabled={isVoiceoverGenerating}
            />
            <SliderInput
              label="Stability"
              value={kokoroStability}
              onChange={setKokoroStability}
              min={KOKORO_VOICEOVER_STABILITY_RANGE.min}
              max={KOKORO_VOICEOVER_STABILITY_RANGE.max}
              step={0.05}
              disabled={isVoiceoverGenerating}
            />
          </div>

          <Input
            aria-label="Kokoro local HTTP endpoint"
            value={kokoroEndpoint}
            onChange={(event) => setKokoroEndpoint(event.currentTarget.value)}
            onBlur={() => void refreshConnectionStatuses()}
            placeholder="http://127.0.0.1:8880/v1/audio/speech"
            className="h-8 text-xs"
          />

          <Textarea
            aria-label="Kokoro voiceover script"
            value={kokoroScript}
            onChange={(event) => setKokoroScript(event.currentTarget.value)}
            placeholder="Type English, हिंदी, or ગુજરાતી voiceover script..."
            className="min-h-20 resize-y bg-secondary/30 text-xs"
            disabled={isVoiceoverGenerating}
          />

          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5"
              onClick={() => void handlePreviewVoice()}
              disabled={isVoiceoverGenerating}
            >
              {isVoiceoverPreviewing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              {isVoiceoverPreviewing ? 'Stop Preview' : 'Preview Voice'}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5"
              onClick={() => void handleGenerateVoiceover()}
              disabled={isVoiceoverGenerating || !kokoroScript.trim()}
            >
              {isVoiceoverGenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <WandSparkles className="h-3.5 w-3.5" />
              )}
              Generate Voice
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              onClick={() => void handleDownloadVoiceover()}
            >
              <Download className="h-3.5 w-3.5" />
              Download Voice File
            </Button>
          </div>
        </div>
      </details>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Import SRT, VTT, or JSON captions in English, Hindi, or Gujarati, slice into 2s intervals,
        auto-caption voiceovers, and export UTF-8 .srt files.
      </p>

      <div className="space-y-1">
        <Label className="text-[11px]">Caption Interval Mode</Label>
        <Select
          value={intervalMode}
          onValueChange={(value) => setIntervalMode(value as CaptionIntervalMode)}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CAPTION_INTERVAL_MODE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value} className="text-xs">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" className="h-8 gap-1.5" onClick={() => captionsInputRef.current?.click()}>
          <FileUp className="h-3.5 w-3.5" />
          Import captions
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          onClick={() => void transcribeSelectedMedia()}
          disabled={isTranscribing || !selectedMediaClip}
        >
          {isTranscribing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <WandSparkles className="h-3.5 w-3.5" />
          )}
          Transcribe
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          onClick={() => void handleAutoCaptionVoiceover()}
          disabled={isTranscribing}
        >
          <Captions className="h-3.5 w-3.5" />
          Auto-Caption This Voiceover
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          onClick={() => void handleDownloadSrt()}
        >
          <Download className="h-3.5 w-3.5" />
          Download .srt File
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          onClick={() => void handleTrimSilenceGaps()}
          disabled={isTrimmingSilence}
        >
          {isTrimmingSilence ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Scissors className="h-3.5 w-3.5" />
          )}
          Trim Silence Gaps (&gt;0.4s)
        </Button>
      </div>

      <Input
        aria-label="Transcriber.Ai local HTTP endpoint"
        value={endpoint}
        onChange={(event) => setEndpoint(event.currentTarget.value)}
        onBlur={() => {
          try {
            window.localStorage.setItem(ENDPOINT_STORAGE_KEY, endpoint.trim())
          } catch {
            toast.error('Could not save the Transcriber.Ai endpoint in local storage.')
          }
          void refreshConnectionStatuses()
        }}
        placeholder="http://127.0.0.1:8000"
        className="h-8 text-xs"
      />
      <p className="text-[10px] text-muted-foreground">
        Optional local endpoint. The active video/audio clip is sent as multipart form data to{' '}
        <code>/transcribe</code>.
      </p>

      <details className="rounded border border-border/70 px-2.5 py-2">
        <summary className="cursor-pointer text-xs font-medium">Text style presets (.json)</summary>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <CaptionStyleFileInput
            onLoad={(presets) => {
              const nextPresets = [...textPresets, ...presets]
              setTextPresets(nextPresets)
              persistPresetList(TEXT_PRESETS_STORAGE_KEY, nextPresets)
              toast.success(
                `Imported ${presets.length} text style${presets.length === 1 ? '' : 's'}.`,
              )
            }}
          />
          <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={exportTextStyle}>
            <Download className="h-3.5 w-3.5" />
            Export selected
          </Button>
          {textPresets.map((preset, index) => (
            <Button
              key={`${preset.name}-${index}`}
              variant="secondary"
              size="sm"
              className="h-8"
              onClick={() => applyTextStyle(preset)}
            >
              Apply {preset.name}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-muted-foreground">
          Export the selected text layer, or apply an imported style and animation to every caption.
        </p>
      </details>

      <details className="rounded border border-border/70 px-2.5 py-2">
        <summary className="cursor-pointer text-xs font-medium">
          Effects and keyframe presets (.json)
        </summary>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <EffectPresetFileInput
            onLoad={(preset) => {
              const nextPresets = [...effectPresets, preset]
              setEffectPresets(nextPresets)
              persistPresetList(EFFECT_PRESETS_STORAGE_KEY, nextPresets)
              toast.success(`Imported "${preset.name}".`)
            }}
          />
          <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={exportEffectPreset}>
            <Download className="h-3.5 w-3.5" />
            Export selected
          </Button>
          {effectPresets.map((preset, index) => (
            <Button
              key={`${preset.name}-${index}`}
              size="sm"
              className="h-8"
              onClick={() => applyEffects(preset)}
            >
              Apply {preset.name}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-muted-foreground">
          Presets carry GPU effects and reusable keyframe animation for the selected layer type.
        </p>
      </details>

      <details className="rounded border border-border/70 px-2.5 py-2">
        <summary className="cursor-pointer text-xs font-medium">Transition presets (.json)</summary>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <TransitionPresetFileInput
            onLoad={(preset) => {
              const nextPresets = [...transitionPresets, preset]
              setTransitionPresets(nextPresets)
              persistPresetList(TRANSITION_PRESETS_STORAGE_KEY, nextPresets)
              toast.success(`Imported "${preset.name}".`)
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5"
            onClick={exportTransitionPreset}
          >
            <Download className="h-3.5 w-3.5" />
            Export selected
          </Button>
          {transitionPresets.map((preset, index) => (
            <Button
              key={`${preset.name}-${index}`}
              size="sm"
              className="h-8"
              onClick={() => applyTransitionStyle(preset)}
            >
              Apply {preset.name}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-muted-foreground">
          Export or apply presentation, easing, direction, and custom parameters on a selected cut.
        </p>
      </details>
    </section>
  )
}
