import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, Loader2, Volume2, WandSparkles, Wifi, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SliderInput } from '@/shared/ui/property-controls'
import {
  getStoredTtsEngine,
  setStoredTtsEngine,
  type StoredTtsEngine,
} from '@/shared/utils/tts-settings'
import { useMediaLibraryStore } from '@/features/editor/deps/media-library'
import {
  KOKORO_TTS_BEST_MODEL,
  KOKORO_VOICE_GENDER_OPTIONS,
  KOKORO_VOICE_LANGUAGE_OPTIONS,
  getFilteredKokoroVoiceOptions,
  kokoroTtsService,
  resolvePrimaryKokoroVoice,
  type KokoroTtsModel,
  type KokoroTtsVoice,
} from '@/features/editor/services/kokoro-tts-service'
import {
  checkKokoroServerConnection,
  downloadVoiceoverFile,
  previewKokoroVoice,
  type KokoroPreviewPlayback,
} from '@/features/editor/services/kokoro-voiceover-service'
import { mossTtsService, type MossTtsVoice } from '@/features/editor/services/moss-tts-service'
import {
  supertonicTtsService,
  type SupertonicTtsLanguageSelection,
  type SupertonicTtsVoice,
} from '@/features/editor/services/supertonic-tts-service'
import {
  KOKORO_VOICEOVER_SIMILARITY_RANGE,
  KOKORO_VOICEOVER_STABILITY_RANGE,
  KOKORO_VOICE_TUNE_PRESETS,
  useKokoroVoiceoverStore,
  type KokoroVoiceGender,
  type KokoroVoiceLanguage,
  type KokoroVoiceTune,
} from '@/shared/state/kokoro-voiceover-store'
import { useTtsGenerateDialogStore } from '@/shared/state/tts-generate-dialog'
import { useTtsGeneration } from '../hooks/use-tts-generation'
import {
  NATIVE_SPEED_ENGINES,
  TTS_SPEED_RANGE_BY_ENGINE,
  TTS_VOICE_CHANGE_HANDLERS,
  TTS_VOICE_KEY_BY_ENGINE,
  TTS_VOICE_OPTION_RESOLVERS,
  TTS_VOICE_OPTIONS_BY_ENGINE,
  type TtsVoiceSelection,
} from '../utils/tts-generate-options'
import { TtsDialogActions } from './tts-dialog-actions'
import { TtsErrorNotice, TtsProgressNotice, TtsUnsupportedNotice } from './tts-dialog-notices'
import { TtsEngineVoiceFields } from './tts-engine-voice-fields'
import { TtsResultPreview } from './tts-result-preview'
import { TtsTextPanel } from './tts-text-panel'

export const TtsGenerateDialog = memo(function TtsGenerateDialog() {
  const { t } = useTranslation()
  const isOpen = useTtsGenerateDialogStore((s) => s.isOpen)
  const initialText = useTtsGenerateDialogStore((s) => s.initialText)
  const sourceItemId = useTtsGenerateDialogStore((s) => s.sourceItemId)
  const close = useTtsGenerateDialogStore((s) => s.close)

  const currentProjectId = useMediaLibraryStore((state) => state.currentProjectId)
  const loadMediaItems = useMediaLibraryStore((state) => state.loadMediaItems)
  const showNotification = useMediaLibraryStore((state) => state.showNotification)

  const kokoroEndpoint = useKokoroVoiceoverStore((s) => s.endpoint)
  const setKokoroEndpoint = useKokoroVoiceoverStore((s) => s.setEndpoint)
  const kokoroLanguage = useKokoroVoiceoverStore((s) => s.language)
  const setKokoroLanguage = useKokoroVoiceoverStore((s) => s.setLanguage)
  const kokoroGender = useKokoroVoiceoverStore((s) => s.gender)
  const setKokoroGender = useKokoroVoiceoverStore((s) => s.setGender)
  const kokoroCustomVoice = useKokoroVoiceoverStore((s) => s.customVoice)
  const setKokoroCustomVoice = useKokoroVoiceoverStore((s) => s.setCustomVoice)
  const kokoroTune = useKokoroVoiceoverStore((s) => s.tune)
  const setKokoroTune = useKokoroVoiceoverStore((s) => s.setTune)
  const kokoroVoiceBlend = useKokoroVoiceoverStore((s) => s.voiceBlend)
  const setKokoroVoiceBlend = useKokoroVoiceoverStore((s) => s.setVoiceBlend)
  const kokoroSimilarity = useKokoroVoiceoverStore((s) => s.similarity)
  const setKokoroSimilarity = useKokoroVoiceoverStore((s) => s.setSimilarity)
  const kokoroStability = useKokoroVoiceoverStore((s) => s.stability)
  const setKokoroStability = useKokoroVoiceoverStore((s) => s.setStability)
  const storeKokoroSpeed = useKokoroVoiceoverStore((s) => s.speed)
  const setStoreKokoroSpeed = useKokoroVoiceoverStore((s) => s.setSpeed)
  const storeKokoroVoice = useKokoroVoiceoverStore((s) => s.voice)
  const setStoreKokoroVoice = useKokoroVoiceoverStore((s) => s.setVoice)

  const [text, setText] = useState('')
  const [engine, setEngine] = useState<StoredTtsEngine>(() => getStoredTtsEngine())
  const [kokoroVoice, setKokoroVoice] = useState<KokoroTtsVoice>(() =>
    resolvePrimaryKokoroVoice(storeKokoroVoice),
  )
  const [mossVoice, setMossVoice] = useState<MossTtsVoice>('Xiaoyu')
  const [supertonicVoice, setSupertonicVoice] = useState<SupertonicTtsVoice>('M3')
  const [supertonicLanguage, setSupertonicLanguage] =
    useState<SupertonicTtsLanguageSelection>('auto')
  const model: KokoroTtsModel = KOKORO_TTS_BEST_MODEL
  const [speed, setSpeed] = useState(() => storeKokoroSpeed)
  const [kokoroConnected, setKokoroConnected] = useState(false)
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [isDownloading, setIsDownloading] = useState(false)
  const [previewNotice, setPreviewNotice] = useState<string | null>(null)
  const previewPlaybackRef = useRef<KokoroPreviewPlayback | null>(null)

  const filteredKokoroVoices = useMemo(
    () => getFilteredKokoroVoiceOptions(kokoroLanguage, kokoroGender),
    [kokoroLanguage, kokoroGender],
  )

  const isKokoroSupported = kokoroTtsService.isSupported()
  const isMossSupported = mossTtsService.isSupported()
  const isSupertonicSupported = supertonicTtsService.isSupported()
  const engineSupport: Record<StoredTtsEngine, boolean> = {
    kokoro: isKokoroSupported,
    moss: isMossSupported,
    supertonic: isSupertonicSupported,
  }
  const isTtsSupported = engineSupport[engine]
  const supportsNativeSpeed = NATIVE_SPEED_ENGINES.includes(engine)
  const { min: speedMin, max: speedMax } = TTS_SPEED_RANGE_BY_ENGINE[engine]
  const effectiveSpeed = supportsNativeSpeed ? speed : 1
  const trimmedText = text.trim()
  const voices: TtsVoiceSelection = {
    kokoro: kokoroCustomVoice.trim()
      ? resolvePrimaryKokoroVoice(kokoroCustomVoice)
      : kokoroVoiceBlend.trim()
        ? resolvePrimaryKokoroVoice(kokoroVoiceBlend)
        : kokoroVoice,
    moss: mossVoice,
    supertonic: supertonicVoice,
  }
  const { value: voice, label: voiceLabel } = TTS_VOICE_OPTION_RESOLVERS[engine](
    voices[TTS_VOICE_KEY_BY_ENGINE[engine]],
  )
  const voiceOptions =
    engine === 'kokoro' && filteredKokoroVoices.length > 0
      ? filteredKokoroVoices
      : TTS_VOICE_OPTIONS_BY_ENGINE[engine]

  const {
    isGenerating,
    isInserting,
    busy,
    canGenerate,
    progress,
    error,
    result,
    inserted,
    generate,
    insert,
    resetSession,
    releaseResult,
  } = useTtsGeneration({
    projectId: currentProjectId,
    sourceItemId,
    text: trimmedText,
    engine,
    voice,
    voiceLabel,
    language: supertonicLanguage,
    speed: effectiveSpeed,
    model,
    isSupported: isTtsSupported,
    loadMediaItems,
    showNotification,
  })

  useEffect(() => {
    if (isOpen) {
      resetSession()
      setText(initialText)
      setEngine(getStoredTtsEngine())
      setPreviewNotice(null)
    } else {
      previewPlaybackRef.current?.stop()
      previewPlaybackRef.current = null
      setIsPreviewing(false)
    }
  }, [isOpen, initialText, resetSession])

  useEffect(() => {
    setStoredTtsEngine(engine)
  }, [engine])

  useEffect(() => {
    if (!isOpen || engine !== 'kokoro') return
    let active = true
    void checkKokoroServerConnection(kokoroEndpoint).then((connected) => {
      if (active) setKokoroConnected(connected)
    })
    return () => {
      active = false
    }
  }, [isOpen, engine, kokoroEndpoint])

  useEffect(() => {
    if (!isOpen) releaseResult(inserted)
  }, [isOpen, inserted, releaseResult])

  useEffect(() => {
    setSpeed((current) => Math.min(speedMax, Math.max(speedMin, current)))
  }, [speedMax, speedMin])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) close()
    },
    [close],
  )

  const handleVoiceChange = useCallback(
    (value: string) => {
      TTS_VOICE_CHANGE_HANDLERS[engine](value, {
        kokoro: (nextVoice) => {
          setKokoroVoice(nextVoice)
          setStoreKokoroVoice(nextVoice)
        },
        moss: setMossVoice,
        supertonic: setSupertonicVoice,
      })
    },
    [engine, setStoreKokoroVoice],
  )

  const handleKokoroLanguageChange = useCallback(
    (nextLang: KokoroVoiceLanguage) => {
      setKokoroLanguage(nextLang)
      const matching = getFilteredKokoroVoiceOptions(nextLang, kokoroGender)
      if (matching[0]) {
        setKokoroVoice(matching[0].value)
        setStoreKokoroVoice(matching[0].value)
      }
    },
    [kokoroGender, setKokoroLanguage, setStoreKokoroVoice],
  )

  const handleKokoroGenderChange = useCallback(
    (nextGender: KokoroVoiceGender) => {
      setKokoroGender(nextGender)
      const matching = getFilteredKokoroVoiceOptions(kokoroLanguage, nextGender)
      if (matching[0]) {
        setKokoroVoice(matching[0].value)
        setStoreKokoroVoice(matching[0].value)
      }
    },
    [kokoroLanguage, setKokoroGender, setStoreKokoroVoice],
  )

  const handleKokoroTuneChange = useCallback(
    (nextTune: KokoroVoiceTune) => {
      setKokoroTune(nextTune)
      const preset = KOKORO_VOICE_TUNE_PRESETS.find((entry) => entry.id === nextTune)
      if (preset) {
        setSpeed(preset.speed)
      }
    },
    [setKokoroTune],
  )

  const handleSpeedChange = useCallback(
    (nextSpeed: number) => {
      setSpeed(nextSpeed)
      if (engine === 'kokoro') {
        setStoreKokoroSpeed(nextSpeed)
      }
    },
    [engine, setStoreKokoroSpeed],
  )

  const handlePreviewVoice = useCallback(async () => {
    if (isPreviewing && previewPlaybackRef.current) {
      previewPlaybackRef.current.stop()
      previewPlaybackRef.current = null
      setIsPreviewing(false)
      return
    }

    setPreviewNotice(null)
    setIsPreviewing(true)
    try {
      const playback = await previewKokoroVoice({
        endpoint: kokoroEndpoint,
        voice: kokoroVoice,
        customVoice: kokoroCustomVoice,
        voiceBlend: kokoroVoiceBlend,
        language: kokoroLanguage,
        tune: kokoroTune,
        speed: effectiveSpeed,
        similarity: kokoroSimilarity,
        stability: kokoroStability,
        text: trimmedText || undefined,
      })
      previewPlaybackRef.current = playback
      setKokoroConnected(playback.mode === 'kokoro')
      setPreviewNotice(
        playback.mode === 'kokoro'
          ? 'Previewing via local Kokoro server.'
          : 'Kokoro server offline — previewing via browser speech synthesis.',
      )
      await playback.finished
    } catch (previewError) {
      setPreviewNotice(
        previewError instanceof Error ? previewError.message : 'Voice preview failed.',
      )
    } finally {
      previewPlaybackRef.current = null
      setIsPreviewing(false)
    }
  }, [
    effectiveSpeed,
    isPreviewing,
    kokoroCustomVoice,
    kokoroEndpoint,
    kokoroLanguage,
    kokoroSimilarity,
    kokoroStability,
    kokoroTune,
    kokoroVoice,
    kokoroVoiceBlend,
    trimmedText,
  ])

  const handleDownloadResult = useCallback(async () => {
    if (!result || isDownloading) return
    setIsDownloading(true)
    try {
      const response = await fetch(result.objectUrl)
      const blob = await response.blob()
      const ext = blob.type.includes('mpeg') || blob.type.includes('mp3') ? 'mp3' : 'wav'
      await downloadVoiceoverFile(blob, `kokoro-voiceover-${Date.now()}.${ext}`)
    } finally {
      setIsDownloading(false)
    }
  }, [isDownloading, result])

  const handleGenerateClick = useCallback(() => {
    void generate()
  }, [generate])

  const handleInsertClick = useCallback(() => {
    void insert()
  }, [insert])

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2">
              <WandSparkles className="h-4 w-4" />
              {t('editor.tts.dialogTitle')}
            </span>
            {engine === 'kokoro' && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  kokoroConnected
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                }`}
              >
                {kokoroConnected ? (
                  <Wifi className="h-3 w-3" />
                ) : (
                  <WifiOff className="h-3 w-3" />
                )}
                {kokoroConnected ? 'Connected' : 'Offline - File Mode'}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t('editor.tts.dialogDescription')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!isTtsSupported && <TtsUnsupportedNotice engine={engine} t={t} />}

          <TtsEngineVoiceFields
            engine={engine}
            onEngineChange={setEngine}
            voice={voice}
            voiceOptions={voiceOptions}
            onVoiceChange={handleVoiceChange}
            language={supertonicLanguage}
            onLanguageChange={setSupertonicLanguage}
            busy={busy}
            t={t}
          />

          {engine === 'kokoro' && (
            <div className="space-y-3 rounded-lg border border-border/80 bg-secondary/20 p-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-[11px]">Language</Label>
                  <Select
                    value={kokoroLanguage}
                    onValueChange={(value) =>
                      handleKokoroLanguageChange(value as KokoroVoiceLanguage)
                    }
                    disabled={busy}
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
                    disabled={busy}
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
                <Label className="text-[11px]">Voice Tune / Delivery Style</Label>
                <Select
                  value={kokoroTune}
                  onValueChange={(value) => handleKokoroTuneChange(value as KokoroVoiceTune)}
                  disabled={busy}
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

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="tts-kokoro-custom-voice" className="text-[11px]">
                    Custom Voice ID (80MB local)
                  </Label>
                  <Input
                    id="tts-kokoro-custom-voice"
                    value={kokoroCustomVoice}
                    onChange={(event) => setKokoroCustomVoice(event.currentTarget.value)}
                    placeholder="e.g. gm_default or hf_alpha"
                    className="h-8 text-xs"
                    disabled={busy}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tts-kokoro-blend" className="text-[11px]">
                    Voice Blend (optional)
                  </Label>
                  <Input
                    id="tts-kokoro-blend"
                    value={kokoroVoiceBlend}
                    onChange={(event) => setKokoroVoiceBlend(event.currentTarget.value)}
                    placeholder="am_adam:0.7,am_michael:0.3"
                    className="h-8 text-xs"
                    disabled={busy}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="tts-kokoro-endpoint" className="text-[11px]">
                  Local Kokoro Endpoint (for preview & Indic voices)
                </Label>
                <Input
                  id="tts-kokoro-endpoint"
                  value={kokoroEndpoint}
                  onChange={(event) => setKokoroEndpoint(event.currentTarget.value)}
                  onBlur={() => {
                    void checkKokoroServerConnection(kokoroEndpoint).then(setKokoroConnected)
                  }}
                  placeholder="http://127.0.0.1:8880/v1/audio/speech"
                  className="h-8 text-xs"
                  disabled={busy}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <SliderInput
                  label="Similarity"
                  value={kokoroSimilarity}
                  onChange={setKokoroSimilarity}
                  min={KOKORO_VOICEOVER_SIMILARITY_RANGE.min}
                  max={KOKORO_VOICEOVER_SIMILARITY_RANGE.max}
                  step={0.05}
                  disabled={busy}
                />
                <SliderInput
                  label="Stability"
                  value={kokoroStability}
                  onChange={setKokoroStability}
                  min={KOKORO_VOICEOVER_STABILITY_RANGE.min}
                  max={KOKORO_VOICEOVER_STABILITY_RANGE.max}
                  step={0.05}
                  disabled={busy}
                />
              </div>
            </div>
          )}

          <TtsTextPanel engine={engine} text={text} onTextChange={setText} busy={busy} t={t} />

          {supportsNativeSpeed && (
            <SliderInput
              label={t('editor.tts.speed')}
              value={speed}
              onChange={handleSpeedChange}
              min={speedMin}
              max={speedMax}
              step={0.05}
              unit="x"
              disabled={busy}
            />
          )}

          {previewNotice && <TtsProgressNotice progress={previewNotice} />}

          {progress && <TtsProgressNotice progress={progress} />}

          {error && <TtsErrorNotice error={error} />}

          {result && (
            <div className="space-y-2">
              <TtsResultPreview result={result} inserted={inserted} t={t} />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 gap-1.5"
                onClick={() => void handleDownloadResult()}
                disabled={isDownloading}
              >
                {isDownloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Download Voice File
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {engine === 'kokoro' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handlePreviewVoice()}
                disabled={busy}
                className="h-8 gap-1.5"
              >
                {isPreviewing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
                {isPreviewing ? 'Stop Preview' : 'Preview Voice'}
              </Button>
            )}

            <TtsDialogActions
              isGenerating={isGenerating}
              isInserting={isInserting}
              hasResult={result !== null}
              inserted={inserted}
              canGenerate={canGenerate}
              onGenerate={handleGenerateClick}
              onInsert={handleInsertClick}
              t={t}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
})
