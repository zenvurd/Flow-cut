import {
  useKokoroVoiceoverStore,
  type KokoroVoiceLanguage,
  type KokoroVoiceTune,
} from '@/shared/state/kokoro-voiceover-store'
import {
  KOKORO_VOICE_PREVIEW_LINES,
  inferKokoroTextLanguage,
} from './kokoro-tts-service'

export interface KokoroVoiceoverOptions {
  endpoint: string
  text: string
  voice: string
  speed: number
  language?: KokoroVoiceLanguage
  tune?: KokoroVoiceTune
  voiceBlend?: string
  customVoice?: string
  similarity?: number
  stability?: number
  signal?: AbortSignal
}

export interface KokoroPreviewOptions {
  endpoint: string
  voice: string
  speed: number
  language: KokoroVoiceLanguage
  tune?: KokoroVoiceTune
  voiceBlend?: string
  customVoice?: string
  similarity?: number
  stability?: number
  text?: string
}

export interface KokoroPreviewPlayback {
  mode: 'kokoro' | 'speech-synthesis'
  stop: () => void
  finished: Promise<void>
}

interface CapacitorBridge {
  isNativePlatform?: () => boolean
  Plugins?: {
    Filesystem?: {
      writeFile?: (options: {
        path: string
        data: string
        directory?: string
        recursive?: boolean
      }) => Promise<{ uri?: string }>
    }
    Share?: {
      share?: (options: {
        title?: string
        text?: string
        url?: string
        dialogTitle?: string
      }) => Promise<unknown>
    }
  }
}

function getAudioExtension(contentType: string): 'wav' | 'mp3' {
  return contentType.includes('mpeg') || contentType.includes('mp3') ? 'mp3' : 'wav'
}

export function resolveEffectiveKokoroVoice({
  voice,
  customVoice,
  voiceBlend,
}: {
  voice: string
  customVoice?: string
  voiceBlend?: string
}): string {
  const blend = voiceBlend?.trim()
  if (blend) return blend

  const custom = customVoice?.trim()
  if (custom) return custom

  return voice.trim() || 'am_adam'
}

function resolveEffectiveLanguage(
  language: KokoroVoiceLanguage | undefined,
  text: string,
): Exclude<KokoroVoiceLanguage, 'auto'> {
  if (language && language !== 'auto') {
    return language
  }
  return inferKokoroTextLanguage(text)
}

function toSpeechSynthesisLang(language: KokoroVoiceLanguage, text: string): string {
  const resolved = resolveEffectiveLanguage(language, text)
  if (resolved === 'hindi') return 'hi-IN'
  if (resolved === 'gujarati') return 'gu-IN'
  return 'en-US'
}

function blobToBase64DataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Could not encode file as Base64 data URI.'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed reading file blob.'))
    reader.readAsDataURL(blob)
  })
}

function dataUrlToBase64Payload(dataUrl: string): string {
  const commaIndex = dataUrl.indexOf(',')
  return commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl
}

function isAndroidWebView(): boolean {
  if (typeof navigator === 'undefined') return false
  const bridge = (globalThis as { Capacitor?: CapacitorBridge }).Capacitor
  if (bridge?.isNativePlatform?.()) return true
  return /Android/i.test(navigator.userAgent)
}

export async function downloadBlobForWebOrAndroid(
  blob: Blob,
  fileName: string,
): Promise<'capacitor' | 'webview-data-uri' | 'blob'> {
  const safeName = fileName.replace(/[\\/:*?"<>|]+/g, '-') || `flowcut-export-${Date.now()}`
  const bridge = (globalThis as { Capacitor?: CapacitorBridge }).Capacitor

  const filesystem = bridge?.Plugins?.Filesystem
  if (filesystem?.writeFile) {
    const dataUrl = await blobToBase64DataUrl(blob)
    const base64 = dataUrlToBase64Payload(dataUrl)
    const result = await filesystem.writeFile({
      path: safeName,
      data: base64,
      directory: 'DOCUMENTS',
      recursive: true,
    })

    const share = bridge?.Plugins?.Share
    if (result?.uri && share?.share) {
      try {
        await share.share({
          title: safeName,
          url: result.uri,
          dialogTitle: 'Save or share file',
        })
      } catch {
        // User cancelling share sheet is non-fatal; file was already written.
      }
    }
    return 'capacitor'
  }

  if (isAndroidWebView()) {
    const dataUrl = await blobToBase64DataUrl(blob)
    const anchor = document.createElement('a')
    anchor.href = dataUrl
    anchor.download = safeName
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    return 'webview-data-uri'
  }

  const objectUrl = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = safeName
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    return 'blob'
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
  }
}

export async function downloadVoiceoverFile(
  fileOrBlob: File | Blob,
  fileName?: string,
): Promise<'capacitor' | 'webview-data-uri' | 'blob'> {
  const fallbackExt = getAudioExtension(fileOrBlob.type || 'audio/wav')
  const resolvedName =
    fileName ||
    (fileOrBlob instanceof File && fileOrBlob.name
      ? fileOrBlob.name
      : `kokoro-voiceover-${Date.now()}.${fallbackExt}`)
  return downloadBlobForWebOrAndroid(fileOrBlob, resolvedName)
}

export async function checkKokoroServerConnection(
  endpoint: string,
  timeoutMs = 2500,
): Promise<boolean> {
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false
  }

  const probePaths = ['/health', '/v1/models', url.pathname]
  for (const path of probePaths) {
    const controller = new AbortController()
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs)
    try {
      const probeUrl = new URL(path, url.origin)
      const response = await fetch(probeUrl, {
        method: path === url.pathname ? 'HEAD' : 'GET',
        signal: controller.signal,
      })
      if (response.status < 500) {
        return true
      }
    } catch {
      // Try next probe path.
    } finally {
      globalThis.clearTimeout(timer)
    }
  }

  return false
}

export async function generateKokoroVoiceover({
  endpoint,
  text,
  voice,
  speed,
  language,
  tune,
  voiceBlend,
  customVoice,
  similarity,
  stability,
  signal,
}: KokoroVoiceoverOptions): Promise<File> {
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    throw new Error('Enter a valid Kokoro endpoint URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Kokoro endpoint must use HTTP or HTTPS.')
  }

  const store = useKokoroVoiceoverStore.getState()
  const resolvedLanguage = resolveEffectiveLanguage(language ?? store.language, text)
  const effectiveVoice = resolveEffectiveKokoroVoice({
    voice,
    customVoice: customVoice ?? store.customVoice,
    voiceBlend: voiceBlend ?? store.voiceBlend,
  })
  const resolvedSimilarity = similarity ?? store.similarity
  const resolvedStability = stability ?? store.stability
  const resolvedTune = tune ?? store.tune

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: 'kokoro',
      input: text,
      text,
      voice: effectiveVoice,
      language: resolvedLanguage,
      speed,
      similarity: resolvedSimilarity,
      stability: resolvedStability,
      tune: resolvedTune,
      response_format: 'wav',
    }),
  })

  if (!response.ok) {
    const detail = (await response.text()).trim()
    throw new Error(
      detail
        ? `Kokoro request failed (${response.status}): ${detail}`
        : `Kokoro request failed with status ${response.status}.`,
    )
  }

  const blob = await response.blob()
  if (blob.size === 0) {
    throw new Error('Kokoro returned an empty audio file.')
  }

  const extension = getAudioExtension(response.headers.get('content-type') ?? blob.type)
  return new File([blob], `kokoro-voiceover-${Date.now()}.${extension}`, {
    type: blob.type || (extension === 'mp3' ? 'audio/mpeg' : 'audio/wav'),
  })
}

export async function previewKokoroVoice({
  endpoint,
  voice,
  speed,
  language,
  tune,
  voiceBlend,
  customVoice,
  similarity,
  stability,
  text,
}: KokoroPreviewOptions): Promise<KokoroPreviewPlayback> {
  const sampleText = text?.trim() || KOKORO_VOICE_PREVIEW_LINES[language]
  const controller = new AbortController()
  const timeout = globalThis.setTimeout(() => controller.abort(), 6000)

  try {
    const file = await generateKokoroVoiceover({
      endpoint,
      text: sampleText,
      voice,
      speed,
      language,
      tune,
      voiceBlend,
      customVoice,
      similarity,
      stability,
      signal: controller.signal,
    })
    globalThis.clearTimeout(timeout)

    const objectUrl = URL.createObjectURL(file)
    const audio = new Audio(objectUrl)
    let cleanedUp = false
    const cleanup = () => {
      if (cleanedUp) return
      cleanedUp = true
      audio.pause()
      URL.revokeObjectURL(objectUrl)
    }

    const finished = new Promise<void>((resolve, reject) => {
      audio.onended = () => {
        cleanup()
        resolve()
      }
      audio.onerror = () => {
        cleanup()
        reject(new Error('Could not play Kokoro voice preview.'))
      }
      void audio.play().catch((error) => {
        cleanup()
        reject(error instanceof Error ? error : new Error('Playback blocked by browser.'))
      })
    })

    return {
      mode: 'kokoro',
      stop: cleanup,
      finished,
    }
  } catch {
    globalThis.clearTimeout(timeout)
  }

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    throw new Error('Kokoro server is offline and Web Speech preview is unavailable.')
  }

  const synth = window.speechSynthesis
  synth.cancel()
  const utterance = new SpeechSynthesisUtterance(sampleText)
  utterance.lang = toSpeechSynthesisLang(language, sampleText)
  utterance.rate = Math.min(2, Math.max(0.5, speed))

  const finished = new Promise<void>((resolve, reject) => {
    utterance.onend = () => resolve()
    utterance.onerror = (event) => {
      if (event.error === 'interrupted' || event.error === 'canceled') {
        resolve()
        return
      }
      reject(new Error(`Offline speech preview failed (${event.error}).`))
    }
    synth.speak(utterance)
  })

  return {
    mode: 'speech-synthesis',
    stop: () => {
      synth.cancel()
    },
    finished,
  }
}
