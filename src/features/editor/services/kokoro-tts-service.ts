import { createLogger } from '@/shared/logging/logger'
import {
  localInferenceRuntimeRegistry,
  useLocalInferenceStore,
} from '@/shared/state/local-inference'
import type { KokoroVoiceGender, KokoroVoiceLanguage } from '@/shared/state/kokoro-voiceover-store'
import { sanitizeAiOutputFileNameSegment } from '@/shared/utils/ai-output-filename'
import {
  updateDownloadProgress,
  type DownloadProgressCache,
} from '@/shared/utils/download-progress'
import { TRANSFORMERS_CACHE_NAME } from '@/shared/utils/local-model-cache'
import { validateTtsGenerateRequest } from './tts-generate-validation'

const logger = createLogger('KokoroTtsService')

type KokoroTtsModule = typeof import('kokoro-js')
type KokoroTtsRuntimeInstance = Awaited<ReturnType<KokoroTtsModule['KokoroTTS']['from_pretrained']>>

interface ProgressInfo {
  status?: string
  file?: string
  loaded?: number
  total?: number
}

interface GenerateSpeechOptions {
  text: string
  voice: KokoroTtsVoice
  speed: number
  model: KokoroTtsModel
  onProgress?: (stage: string) => void
}

interface KokoroRuntime {
  tts: KokoroTtsRuntimeInstance
  model: KokoroTtsModel
}

interface KokoroTtsModelOption {
  value: string
  label: string
  downloadLabel: string
  qualityLabel: string
  estimatedBytes: number
  dtype: 'fp32'
  cacheMatchFragments: string[]
}

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'

const MODEL_CONFIGS = {
  fp32: {
    value: 'fp32',
    label: 'Best',
    downloadLabel: '310 MB',
    qualityLabel: 'Best quality',
    estimatedBytes: 325_532_232,
    dtype: 'fp32',
    cacheMatchFragments: ['/onnx-community/kokoro-82m-v1.0-onnx/', '/onnx/model.onnx'],
  },
} as const satisfies Record<string, KokoroTtsModelOption>

export type KokoroTtsModel = keyof typeof MODEL_CONFIGS
type KokoroTtsModelConfig = (typeof MODEL_CONFIGS)[KokoroTtsModel]
export const KOKORO_TTS_BEST_MODEL: KokoroTtsModel = 'fp32'

export const KOKORO_VOICE_LANGUAGE_OPTIONS: ReadonlyArray<{
  value: KokoroVoiceLanguage
  label: string
}> = [
  { value: 'english', label: 'English' },
  { value: 'hindi', label: 'Hindi' },
  { value: 'gujarati', label: 'Gujarati' },
  { value: 'auto', label: 'Auto' },
]

export const KOKORO_VOICE_GENDER_OPTIONS: ReadonlyArray<{
  value: KokoroVoiceGender
  label: string
}> = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
]

export const KOKORO_VOICE_PREVIEW_LINES: Record<KokoroVoiceLanguage, string> = {
  english: 'Hi, I am Adam, and this is my voice—I hope you like it.',
  hindi: 'नमस्ते, मैं आपकी आवाज़ हूँ, और यह कोकोरो वॉयस का प्रीव्यू है।',
  gujarati: 'નમસ્તે, હું તમારો અવાજ છું, અને આ કોકોરો વૉઇસનો પ્રિવ્યુ છે.',
  auto: 'Hi, I am Adam, and this is my voice—I hope you like it.',
}

export const KOKORO_TTS_VOICE_OPTIONS = [
  { value: 'am_adam', label: 'Adam (US, M - Natural Default)', language: 'english', gender: 'male' },
  { value: 'am_michael', label: 'Michael (US, M)', language: 'english', gender: 'male' },
  { value: 'am_fenrir', label: 'Fenrir (US, M)', language: 'english', gender: 'male' },
  { value: 'bm_george', label: 'George (UK, M)', language: 'english', gender: 'male' },
  { value: 'am_puck', label: 'Puck (US, M)', language: 'english', gender: 'male' },
  { value: 'am_echo', label: 'Echo (US, M)', language: 'english', gender: 'male' },
  { value: 'am_eric', label: 'Eric (US, M)', language: 'english', gender: 'male' },
  { value: 'am_liam', label: 'Liam (US, M)', language: 'english', gender: 'male' },
  { value: 'am_onyx', label: 'Onyx (US, M)', language: 'english', gender: 'male' },
  { value: 'am_santa', label: 'Santa (US, M)', language: 'english', gender: 'male' },
  { value: 'bm_fable', label: 'Fable (UK, M)', language: 'english', gender: 'male' },
  { value: 'bm_lewis', label: 'Lewis (UK, M)', language: 'english', gender: 'male' },
  { value: 'bm_daniel', label: 'Daniel (UK, M)', language: 'english', gender: 'male' },
  { value: 'af_heart', label: 'Heart (US, F)', language: 'english', gender: 'female' },
  { value: 'af_bella', label: 'Bella (US, F)', language: 'english', gender: 'female' },
  { value: 'af_sky', label: 'Sky (US, F)', language: 'english', gender: 'female' },
  { value: 'bf_emma', label: 'Emma (UK, F)', language: 'english', gender: 'female' },
  { value: 'af_nicole', label: 'Nicole (US, F)', language: 'english', gender: 'female' },
  { value: 'af_sarah', label: 'Sarah (US, F)', language: 'english', gender: 'female' },
  { value: 'af_alloy', label: 'Alloy (US, F)', language: 'english', gender: 'female' },
  { value: 'af_aoede', label: 'Aoede (US, F)', language: 'english', gender: 'female' },
  { value: 'af_jessica', label: 'Jessica (US, F)', language: 'english', gender: 'female' },
  { value: 'af_kore', label: 'Kore (US, F)', language: 'english', gender: 'female' },
  { value: 'af_nova', label: 'Nova (US, F)', language: 'english', gender: 'female' },
  { value: 'af_river', label: 'River (US, F)', language: 'english', gender: 'female' },
  { value: 'bf_isabella', label: 'Isabella (UK, F)', language: 'english', gender: 'female' },
  { value: 'bf_alice', label: 'Alice (UK, F)', language: 'english', gender: 'female' },
  { value: 'bf_lily', label: 'Lily (UK, F)', language: 'english', gender: 'female' },
  { value: 'hm_omega', label: 'Omega (Hindi, M)', language: 'hindi', gender: 'male' },
  { value: 'hm_psi', label: 'Psi (Hindi, M)', language: 'hindi', gender: 'male' },
  { value: 'hf_alpha', label: 'Alpha (Hindi, F)', language: 'hindi', gender: 'female' },
  { value: 'hf_beta', label: 'Beta (Hindi, F)', language: 'hindi', gender: 'female' },
  { value: 'gm_default', label: 'Default (Gujarati, M)', language: 'gujarati', gender: 'male' },
  { value: 'gf_default', label: 'Default (Gujarati, F)', language: 'gujarati', gender: 'female' },
] as const

export type KokoroTtsVoice = (typeof KOKORO_TTS_VOICE_OPTIONS)[number]['value']
export type KokoroTtsVoiceOption = (typeof KOKORO_TTS_VOICE_OPTIONS)[number]

export function getFilteredKokoroVoiceOptions(
  language: KokoroVoiceLanguage,
  gender: KokoroVoiceGender,
): KokoroTtsVoiceOption[] {
  if (language === 'auto') {
    return KOKORO_TTS_VOICE_OPTIONS.filter((option) => option.gender === gender)
  }
  return KOKORO_TTS_VOICE_OPTIONS.filter(
    (option) => option.language === language && option.gender === gender,
  )
}

export function inferKokoroTextLanguage(text: string): Exclude<KokoroVoiceLanguage, 'auto'> {
  if (/[\u0900-\u097F]/.test(text)) return 'hindi'
  if (/[\u0A80-\u0AFF]/.test(text)) return 'gujarati'
  return 'english'
}

export function resolvePrimaryKokoroVoice(voiceOrBlend: string): KokoroTtsVoice {
  const trimmed = voiceOrBlend.trim()
  if (!trimmed) return 'am_adam'

  const parts = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [idPart, weightPart] = entry.split(':')
      const id = (idPart ?? '').trim()
      const weight = weightPart !== undefined ? Number.parseFloat(weightPart) : 1
      return { id, weight: Number.isFinite(weight) ? weight : 1 }
    })
    .filter((entry) => entry.id.length > 0)
    .sort((a, b) => b.weight - a.weight)

  const candidate = parts[0]?.id ?? trimmed
  const known = KOKORO_TTS_VOICE_OPTIONS.find((option) => option.value === candidate)
  return known ? known.value : 'am_adam'
}

function createOutputFileName(text: string, voice: KokoroTtsVoice, model: KokoroTtsModel): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `ai-tts-${sanitizeAiOutputFileNameSegment(text, 'speech')}-${voice}-${model}-${timestamp}.wav`
}

export function getKokoroTtsModelOption(model: KokoroTtsModel): KokoroTtsModelConfig {
  return MODEL_CONFIGS[model]
}

export function getKokoroTtsVoiceOption(voice: KokoroTtsVoice): {
  value: KokoroTtsVoice
  label: string
} {
  return (
    KOKORO_TTS_VOICE_OPTIONS.find((option) => option.value === voice) ?? {
      value: voice,
      label: voice,
    }
  )
}

const KOKORO_TTS_MAX_CHARS_PER_SEGMENT = 220

function normalizeKokoroText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function splitSentenceLikeUnits(text: string): string[] {
  const paragraphs = normalizeKokoroText(text)
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)

  const units: string[] = []

  for (const paragraph of paragraphs) {
    const sentences = paragraph.match(/[^.!?;:,\n।॥]+(?:[.!?;:,।॥]+|$)/g) ?? [paragraph]
    for (const sentence of sentences) {
      const trimmed = sentence.trim()
      if (trimmed) {
        units.push(trimmed)
      }
    }
  }

  return units
}

function splitLongUnit(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) {
    return [text]
  }

  const words = text.split(/\s+/).filter(Boolean)
  const chunks: string[] = []
  let current = ''

  for (const word of words) {
    if (!current) {
      current = word
      continue
    }

    const candidate = `${current} ${word}`
    if (candidate.length <= maxChars) {
      current = candidate
      continue
    }

    chunks.push(current)
    current = word
  }

  if (current) {
    chunks.push(current)
  }

  return chunks
}

function chunkTextForKokoro(text: string, maxChars = KOKORO_TTS_MAX_CHARS_PER_SEGMENT): string[] {
  const units = splitSentenceLikeUnits(text)
  const segments: string[] = []
  let current = ''

  const flushCurrent = () => {
    const trimmed = current.trim()
    if (trimmed) {
      segments.push(trimmed)
    }
    current = ''
  }

  for (const unit of units) {
    const normalizedUnit = unit.trim()
    if (!normalizedUnit) {
      continue
    }

    if (normalizedUnit.length > maxChars) {
      flushCurrent()
      for (const longChunk of splitLongUnit(normalizedUnit, maxChars)) {
        if (longChunk.trim()) {
          segments.push(longChunk.trim())
        }
      }
      continue
    }

    const candidate = current ? `${current} ${normalizedUnit}` : normalizedUnit
    if (candidate.length <= maxChars) {
      current = candidate
    } else {
      flushCurrent()
      current = normalizedUnit
    }
  }

  flushCurrent()

  return segments.length > 0 ? segments : [normalizeKokoroText(text)]
}

function getRawAudioChunks(audio: { audio?: unknown }): Float32Array[] | null {
  const rawAudio = audio.audio

  if (rawAudio instanceof Float32Array) {
    return [rawAudio]
  }

  if (Array.isArray(rawAudio)) {
    for (const chunk of rawAudio) {
      if (!(chunk instanceof Float32Array)) {
        return null
      }
    }

    return rawAudio
  }

  return null
}

function getTotalSampleLength(chunks: Float32Array[]): number {
  let total = 0
  for (const chunk of chunks) {
    total += chunk.length
  }
  return total
}

function createWavBlob(chunks: Float32Array[], sampleRate: number): Blob {
  const totalLength = getTotalSampleLength(chunks)
  const headerBuffer = new ArrayBuffer(44)
  const view = new DataView(headerBuffer)

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i))
    }
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + totalLength * 4, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 3, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 32, true)
  writeString(36, 'data')
  view.setUint32(40, totalLength * 4, true)

  const audioBuffers = chunks.map((chunk) => {
    const buffer = new ArrayBuffer(chunk.byteLength)
    new Uint8Array(buffer).set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
    return buffer
  })

  return new Blob([headerBuffer, ...audioBuffers], { type: 'audio/wav' })
}

function getAudioDurationSeconds(chunks: Float32Array[], sampleRate: number): number {
  return sampleRate > 0 ? getTotalSampleLength(chunks) / sampleRate : 0
}

class KokoroTtsService {
  private readonly runtimeFeature = 'tts'
  private readonly runtimeFeatureLabel = 'Kokoro TTS'
  private modulePromise: Promise<KokoroTtsModule> | null = null
  private runtimePromises = new Map<KokoroTtsModel, Promise<KokoroRuntime>>()
  private activeJobs = new Map<KokoroTtsModel, number>()
  private generationChains = new Map<KokoroTtsModel, Promise<void>>()

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'gpu' in navigator
  }

  private async isModelCached(model: KokoroTtsModel): Promise<boolean> {
    try {
      const cacheStorage = globalThis.caches
      if (!cacheStorage) return false
      if (!(await cacheStorage.has(TRANSFORMERS_CACHE_NAME))) return false

      const cache = await cacheStorage.open(TRANSFORMERS_CACHE_NAME)
      const keys = await cache.keys()
      const { cacheMatchFragments } = MODEL_CONFIGS[model]

      return cacheMatchFragments.some((fragment) =>
        keys.some((request) => request.url.toLowerCase().includes(fragment)),
      )
    } catch {
      return false
    }
  }

  private getRuntimeId(model: KokoroTtsModel): string {
    return `kokoro-tts:${model}`
  }

  private getModule(): Promise<KokoroTtsModule> {
    if (!this.modulePromise) {
      this.modulePromise = import('kokoro-js')
    }

    return this.modulePromise
  }

  private upsertRuntime(
    model: KokoroTtsModel,
    state: 'loading' | 'running' | 'ready' | 'error',
    errorMessage?: string,
  ): void {
    const runtimeId = this.getRuntimeId(model)
    const existing = useLocalInferenceStore.getState().runtimesById[runtimeId]
    const config = MODEL_CONFIGS[model]
    const now = Date.now()
    const activeJobs = this.activeJobs.get(model) ?? 0

    if (existing) {
      localInferenceRuntimeRegistry.updateRuntime(runtimeId, {
        feature: this.runtimeFeature,
        featureLabel: this.runtimeFeatureLabel,
        modelKey: model,
        modelLabel: config.label,
        backend: 'webgpu',
        state,
        estimatedBytes: config.estimatedBytes,
        activeJobs,
        unloadable: true,
        errorMessage,
        lastUsedAt: now,
      })
      return
    }

    localInferenceRuntimeRegistry.registerRuntime(
      {
        id: runtimeId,
        feature: this.runtimeFeature,
        featureLabel: this.runtimeFeatureLabel,
        modelKey: model,
        modelLabel: config.label,
        backend: 'webgpu',
        state,
        estimatedBytes: config.estimatedBytes,
        activeJobs,
        loadedAt: now,
        lastUsedAt: now,
        unloadable: true,
        errorMessage,
      },
      {
        unload: () => this.unloadModel(model),
      },
    )
  }

  private incrementJobs(model: KokoroTtsModel): void {
    const nextJobs = (this.activeJobs.get(model) ?? 0) + 1
    this.activeJobs.set(model, nextJobs)
    this.upsertRuntime(model, 'running')
  }

  private decrementJobs(model: KokoroTtsModel): void {
    const nextJobs = Math.max(0, (this.activeJobs.get(model) ?? 0) - 1)
    this.activeJobs.set(model, nextJobs)
    this.upsertRuntime(model, 'ready')
  }

  private async ensureRuntime(
    model: KokoroTtsModel,
    onProgress?: (stage: string) => void,
  ): Promise<KokoroRuntime> {
    const existingPromise = this.runtimePromises.get(model)
    if (existingPromise) {
      return existingPromise
    }

    this.upsertRuntime(model, 'loading')

    const runtimePromise = (async () => {
      const module = await this.getModule()
      const config = MODEL_CONFIGS[model]
      const cached = await this.isModelCached(model)
      const loadVerb = cached ? 'Loading' : 'Downloading'
      const downloadCache: DownloadProgressCache = new Map()

      onProgress?.(
        cached
          ? `Loading Kokoro ${config.label.toLowerCase()} from cache...`
          : `Downloading Kokoro ${config.label.toLowerCase()} (${config.downloadLabel})...`,
      )

      const tts = await module.KokoroTTS.from_pretrained(MODEL_ID, {
        device: 'webgpu',
        dtype: config.dtype,
        progress_callback: (progress: ProgressInfo) => {
          if (progress.status !== 'progress' && progress.status !== 'download') {
            return
          }
          const downloadProgress = updateDownloadProgress(progress, downloadCache)
          if (downloadProgress) {
            onProgress?.(
              `${loadVerb} Kokoro ${config.label.toLowerCase()} (${Math.round(downloadProgress.fraction * 100)}%)...`,
            )
          }
        },
      })

      this.upsertRuntime(model, 'ready')
      return { tts, model }
    })()

    this.runtimePromises.set(model, runtimePromise)

    try {
      return await runtimePromise
    } catch (error) {
      this.runtimePromises.delete(model)
      const message = error instanceof Error ? error.message : String(error)
      logger.error(`Failed to initialize ${model} Kokoro TTS runtime`, error)
      this.upsertRuntime(model, 'error', message)
      throw error
    }
  }

  private async withGenerationLock<T>(model: KokoroTtsModel, task: () => Promise<T>): Promise<T> {
    const previous = this.generationChains.get(model) ?? Promise.resolve()
    let releaseCurrent = () => {}
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve
    })
    const queued = previous.then(() => current)
    this.generationChains.set(model, queued)

    await previous

    try {
      return await task()
    } finally {
      releaseCurrent()
      if (this.generationChains.get(model) === queued) {
        this.generationChains.delete(model)
      }
    }
  }

  async unloadModel(model: KokoroTtsModel): Promise<void> {
    const runtimeId = this.getRuntimeId(model)
    const runtimePromise = this.runtimePromises.get(model)

    if (!runtimePromise) {
      localInferenceRuntimeRegistry.unregisterRuntime(runtimeId)
      this.activeJobs.delete(model)
      return
    }

    try {
      const pendingGeneration = this.generationChains.get(model)
      if (pendingGeneration) {
        await pendingGeneration
      }

      const runtime = await runtimePromise
      await runtime.tts.model.dispose()
    } catch (error) {
      logger.warn(`Failed to unload ${model} Kokoro TTS runtime cleanly`, error)
    } finally {
      this.runtimePromises.delete(model)
      this.generationChains.delete(model)
      this.activeJobs.delete(model)
      localInferenceRuntimeRegistry.unregisterRuntime(runtimeId)
    }
  }

  async generateSpeechFile({
    text,
    voice,
    speed,
    model,
    onProgress,
  }: GenerateSpeechOptions): Promise<{ blob: Blob; file: File; duration: number }> {
    const trimmedText = validateTtsGenerateRequest({
      text,
      isSupported: this.isSupported(),
      unsupportedMessage: 'WebGPU is not available in this browser.',
    })

    const resolvedVoice = resolvePrimaryKokoroVoice(voice)

    return this.withGenerationLock(model, async () => {
      const runtime = await this.ensureRuntime(model, onProgress)

      this.incrementJobs(model)

      try {
        onProgress?.('Preparing text...')
        onProgress?.('Generating speech...')
        const segments = chunkTextForKokoro(trimmedText)
        const collectedChunks: Float32Array[] = []
        let sampleRate = 0

        for (const [index, segment] of segments.entries()) {
          onProgress?.(`Generating speech segment ${index + 1}/${segments.length}...`)
          const audio = await runtime.tts.generate(segment, { voice: resolvedVoice, speed })
          const chunks = getRawAudioChunks(audio)
          if (!chunks || chunks.length === 0) {
            throw new Error('Kokoro returned an empty audio segment.')
          }

          if (sampleRate === 0) {
            sampleRate = audio.sampling_rate
          }

          collectedChunks.push(...chunks)
        }

        if (collectedChunks.length === 0) {
          throw new Error('Kokoro did not return any audio.')
        }

        const blob = createWavBlob(collectedChunks, sampleRate)
        const file = new File([blob], createOutputFileName(trimmedText, resolvedVoice, model), {
          type: 'audio/wav',
          lastModified: Date.now(),
        })

        return {
          blob,
          file,
          duration: getAudioDurationSeconds(collectedChunks, sampleRate),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(`Failed to generate speech with ${model} Kokoro TTS runtime`, error)
        this.upsertRuntime(model, 'error', message)
        throw error
      } finally {
        this.decrementJobs(model)
      }
    })
  }
}

export const kokoroTtsService = new KokoroTtsService()
