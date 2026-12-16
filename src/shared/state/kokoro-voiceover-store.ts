import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const DEFAULT_KOKORO_ENDPOINT = 'http://127.0.0.1:8880/v1/audio/speech'
export const DEFAULT_KOKORO_VOICE = 'am_adam'
export const KOKORO_VOICEOVER_SPEED_RANGE = { min: 0.5, max: 2 } as const
export const KOKORO_VOICEOVER_SIMILARITY_RANGE = { min: 0, max: 1 } as const
export const KOKORO_VOICEOVER_STABILITY_RANGE = { min: 0, max: 1 } as const

export type KokoroVoiceLanguage = 'english' | 'hindi' | 'gujarati' | 'auto'
export type KokoroVoiceGender = 'male' | 'female'
export type KokoroVoiceTune =
  | 'natural-storytelling'
  | 'energetic-hook'
  | 'calm-documentary'
  | 'clear-explainer'

export interface KokoroVoiceTunePreset {
  id: KokoroVoiceTune
  label: string
  description: string
  speed: number
  similarity: number
  stability: number
}

export const KOKORO_VOICE_TUNE_PRESETS: readonly KokoroVoiceTunePreset[] = [
  {
    id: 'natural-storytelling',
    label: 'Natural Storytelling',
    description: 'Balanced pacing and warmth for narrative voiceovers.',
    speed: 1,
    similarity: 0.75,
    stability: 0.65,
  },
  {
    id: 'energetic-hook',
    label: 'Energetic Hook',
    description: 'Punchy, faster delivery for intros and short-form hooks.',
    speed: 1.15,
    similarity: 0.85,
    stability: 0.45,
  },
  {
    id: 'calm-documentary',
    label: 'Calm Documentary',
    description: 'Steady, composed cadence with high vocal stability.',
    speed: 0.92,
    similarity: 0.7,
    stability: 0.85,
  },
  {
    id: 'clear-explainer',
    label: 'Clear Explainer',
    description: 'Crisp articulation for tutorials and walkthroughs.',
    speed: 1.02,
    similarity: 0.8,
    stability: 0.75,
  },
] as const

function clampToRange(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

interface KokoroVoiceoverState {
  endpoint: string
  voice: string
  customVoice: string
  language: KokoroVoiceLanguage
  gender: KokoroVoiceGender
  tune: KokoroVoiceTune
  voiceBlend: string
  speed: number
  similarity: number
  stability: number
  script: string
  lastGeneratedDuration: number | null
  setEndpoint: (endpoint: string) => void
  setVoice: (voice: string) => void
  setCustomVoice: (customVoice: string) => void
  setLanguage: (language: KokoroVoiceLanguage) => void
  setGender: (gender: KokoroVoiceGender) => void
  setTune: (tune: KokoroVoiceTune) => void
  setVoiceBlend: (voiceBlend: string) => void
  setSpeed: (speed: number) => void
  setSimilarity: (similarity: number) => void
  setStability: (stability: number) => void
  setScript: (script: string) => void
  setLastGeneratedDuration: (duration: number | null) => void
}

export const useKokoroVoiceoverStore = create<KokoroVoiceoverState>()(
  persist(
    (set) => ({
      endpoint: DEFAULT_KOKORO_ENDPOINT,
      voice: DEFAULT_KOKORO_VOICE,
      customVoice: '',
      language: 'english',
      gender: 'male',
      tune: 'natural-storytelling',
      voiceBlend: '',
      speed: 1,
      similarity: 0.75,
      stability: 0.65,
      script: '',
      lastGeneratedDuration: null,
      setEndpoint: (endpoint) => set({ endpoint }),
      setVoice: (voice) => set({ voice }),
      setCustomVoice: (customVoice) => set({ customVoice }),
      setLanguage: (language) => set({ language }),
      setGender: (gender) => set({ gender }),
      setTune: (tune) => {
        const preset = KOKORO_VOICE_TUNE_PRESETS.find((entry) => entry.id === tune)
        if (!preset) {
          set({ tune })
          return
        }
        set({
          tune,
          speed: preset.speed,
          similarity: preset.similarity,
          stability: preset.stability,
        })
      },
      setVoiceBlend: (voiceBlend) => set({ voiceBlend }),
      setSpeed: (speed) =>
        set({
          speed: clampToRange(
            speed,
            KOKORO_VOICEOVER_SPEED_RANGE.min,
            KOKORO_VOICEOVER_SPEED_RANGE.max,
            1,
          ),
        }),
      setSimilarity: (similarity) =>
        set({
          similarity: clampToRange(
            similarity,
            KOKORO_VOICEOVER_SIMILARITY_RANGE.min,
            KOKORO_VOICEOVER_SIMILARITY_RANGE.max,
            0.75,
          ),
        }),
      setStability: (stability) =>
        set({
          stability: clampToRange(
            stability,
            KOKORO_VOICEOVER_STABILITY_RANGE.min,
            KOKORO_VOICEOVER_STABILITY_RANGE.max,
            0.65,
          ),
        }),
      setScript: (script) => set({ script }),
      setLastGeneratedDuration: (lastGeneratedDuration) => set({ lastGeneratedDuration }),
    }),
    {
      name: 'freecut-kokoro-voiceover',
      partialize: ({
        endpoint,
        voice,
        customVoice,
        language,
        gender,
        tune,
        voiceBlend,
        speed,
        similarity,
        stability,
        script,
      }) => ({
        endpoint,
        voice,
        customVoice,
        language,
        gender,
        tune,
        voiceBlend,
        speed,
        similarity,
        stability,
        script,
      }),
    },
  ),
)
