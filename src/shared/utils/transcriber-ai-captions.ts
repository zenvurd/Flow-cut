import { inferSubtitleFormat, parseSrt, parseVtt, serializeSrt, type SubtitleCue } from './subtitles'

export interface TranscriberCaptionWord {
  start: number
  end: number
  text: string
}

export interface TranscriberCaption {
  id: string
  start: number
  end: number
  text: string
  words?: TranscriberCaptionWord[]
}

export interface TranscriberCaptionParseResult {
  captions: TranscriberCaption[]
  warnings: string[]
}

export type CaptionIntervalMode = 'two-second' | 'viral-burst' | 'original'

export const CAPTION_INTERVAL_MODE_OPTIONS: ReadonlyArray<{
  value: CaptionIntervalMode
  label: string
}> = [
  { value: 'two-second', label: '2-Second Chunks (0–2s, 2–4s, 4–6s...)' },
  { value: 'viral-burst', label: 'Viral Word-Burst (2–3 words per cue)' },
  { value: 'original', label: 'Original Timestamps' },
]

export function parseTranscriberCaptionFile(
  fileName: string,
  content: string,
): TranscriberCaptionParseResult {
  const format = inferSubtitleFormat(fileName)
  if (format) {
    const parsed = format === 'srt' ? parseSrt(content) : parseVtt(content)
    return {
      captions: parsed.cues.map(cueToCaption),
      warnings: parsed.warnings,
    }
  }

  if (!fileName.toLowerCase().endsWith('.json')) {
    throw new Error('Choose an .srt, .vtt, or timestamped .json file.')
  }

  return parseTranscriberCaptionJson(JSON.parse(content) as unknown)
}

export function parseTranscriberCaptionJson(value: unknown): TranscriberCaptionParseResult {
  const entries = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.segments)
      ? value.segments
      : null
  if (!entries) {
    throw new Error('Caption JSON must be an array or an object with a segments array.')
  }

  const warnings: string[] = []
  const captions: TranscriberCaption[] = []
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry)) {
      warnings.push(`Skipped caption ${index + 1}: expected an object.`)
      continue
    }
    const start = entry.start
    const end = entry.end
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      end <= Math.max(0, start) ||
      text.length === 0
    ) {
      warnings.push(`Skipped caption ${index + 1}: start, end, and text are invalid.`)
      continue
    }

    const words = Array.isArray(entry.words)
      ? entry.words.flatMap((word, wordIndex) => {
          if (!isRecord(word)) return []
          if (
            typeof word.start !== 'number' ||
            !Number.isFinite(word.start) ||
            typeof word.end !== 'number' ||
            !Number.isFinite(word.end) ||
            word.end <= word.start ||
            typeof word.text !== 'string' ||
            word.text.trim().length === 0
          ) {
            warnings.push(`Skipped invalid word ${wordIndex + 1} in caption ${index + 1}.`)
            return []
          }
          return [{ start: word.start, end: word.end, text: word.text.trim() }]
        })
      : undefined

    captions.push({
      id: `caption-${index + 1}`,
      start: Math.max(0, start),
      end,
      text,
      ...(words && words.length > 0
        ? { words: words.toSorted((left, right) => left.start - right.start) }
        : {}),
    })
  }

  captions.sort((left, right) => left.start - right.start)
  if (captions.length === 0 && entries.length > 0) {
    warnings.push('No valid caption segments were found.')
  }
  return { captions, warnings }
}

function splitUnicodeWords(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return []
  return normalized.split(' ').filter(Boolean)
}

function extractTimedWords(captions: readonly TranscriberCaption[]): TranscriberCaptionWord[] {
  const sorted = [...captions]
    .filter((caption) => caption.text.trim().length > 0 && caption.end > caption.start)
    .sort((left, right) => left.start - right.start)

  const result: TranscriberCaptionWord[] = []

  for (const caption of sorted) {
    if (caption.words && caption.words.length > 0) {
      for (const word of caption.words) {
        const trimmed = word.text.trim()
        if (!trimmed || word.end <= word.start) continue
        result.push({
          start: Math.max(0, word.start),
          end: Math.max(word.start + 0.02, word.end),
          text: trimmed,
        })
      }
      continue
    }

    const words = splitUnicodeWords(caption.text)
    if (words.length === 0) continue

    const start = Math.max(0, caption.start)
    const end = Math.max(start + 0.05, caption.end)
    const totalDuration = end - start
    const weights = words.map((word) => Math.max(1, Array.from(word).length))
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)

    let cursor = start
    for (let index = 0; index < words.length; index += 1) {
      const wordText = words[index]!
      const isLast = index === words.length - 1
      const wordDuration = isLast
        ? Math.max(0.02, end - cursor)
        : (totalDuration * weights[index]!) / totalWeight
      const wordEnd = isLast ? end : Math.min(end, cursor + wordDuration)
      result.push({
        start: cursor,
        end: Math.max(cursor + 0.02, wordEnd),
        text: wordText,
      })
      cursor = wordEnd
    }
  }

  return result.sort((left, right) => left.start - right.start)
}

export function sliceCaptionsByIntervalMode(
  captions: readonly TranscriberCaption[],
  mode: CaptionIntervalMode,
  options?: { chunkSeconds?: number },
): TranscriberCaption[] {
  const cleanCaptions = [...captions]
    .filter((caption) => caption.text.trim().length > 0 && caption.end > Math.max(0, caption.start))
    .map((caption) => ({
      ...caption,
      start: Math.max(0, caption.start),
      text: caption.text.trim(),
    }))
    .sort((left, right) => left.start - right.start)

  if (cleanCaptions.length === 0 || mode === 'original') {
    return cleanCaptions
  }

  const timedWords = extractTimedWords(cleanCaptions)
  if (timedWords.length === 0) {
    return cleanCaptions
  }

  if (mode === 'two-second') {
    const chunkSeconds =
      options?.chunkSeconds && options.chunkSeconds > 0 ? options.chunkSeconds : 2
    const buckets = new Map<number, TranscriberCaptionWord[]>()

    for (const word of timedWords) {
      const anchor = Math.max(0, word.start + (word.end - word.start) * 0.25)
      const bucketIndex = Math.floor(anchor / chunkSeconds)
      const existing = buckets.get(bucketIndex)
      if (existing) {
        existing.push(word)
      } else {
        buckets.set(bucketIndex, [word])
      }
    }

    const sortedBuckets = [...buckets.entries()].sort((a, b) => a[0] - b[0])
    return sortedBuckets.map(([bucketIndex, bucketWords], index) => {
      const start = Number((bucketIndex * chunkSeconds).toFixed(3))
      const end = Number(((bucketIndex + 1) * chunkSeconds).toFixed(3))
      return {
        id: `caption-2s-${index + 1}`,
        start,
        end,
        text: bucketWords.map((word) => word.text).join(' '),
        words: bucketWords.map((word) => ({
          start: Math.max(start, Math.min(end - 0.02, word.start)),
          end: Math.min(end, Math.max(start + 0.02, word.end)),
          text: word.text,
        })),
      }
    })
  }

  const bursts: TranscriberCaption[] = []
  let index = 0

  while (index < timedWords.length) {
    const remaining = timedWords.length - index
    let take = Math.min(3, remaining)

    if (remaining === 4) {
      take = 2
    } else if (take === 3) {
      const w0 = timedWords[index]!
      const w1 = timedWords[index + 1]!
      const combinedLen = Array.from(`${w0.text} ${w1.text}`).length
      if (/[.!?।॥,;:]/.test(w1.text) || combinedLen >= 16) {
        take = 2
      }
    }

    const slice = timedWords.slice(index, index + take)
    const first = slice[0]!
    const last = slice[slice.length - 1]!
    const start = first.start
    const end = Math.max(start + 0.15, last.end)

    bursts.push({
      id: `caption-burst-${bursts.length + 1}`,
      start,
      end,
      text: slice.map((word) => word.text).join(' '),
      words: slice,
    })

    index += take
  }

  return bursts
}

export function createTranscriptCaptionsFromText(
  text: string,
  durationSeconds: number,
  startOffsetSeconds = 0,
  mode: CaptionIntervalMode = 'two-second',
): TranscriberCaption[] {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return []

  const wordCount = splitUnicodeWords(normalized).length
  const safeDuration =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : Math.max(2, Math.ceil((wordCount / 2.6) * 2))

  const baseCaptions = sliceCaptionsByIntervalMode(
    [
      {
        id: 'voiceover-transcript-1',
        start: 0,
        end: safeDuration,
        text: normalized,
      },
    ],
    mode,
  )

  if (startOffsetSeconds <= 0) {
    return baseCaptions
  }

  return baseCaptions.map((caption) => ({
    ...caption,
    start: Number((caption.start + startOffsetSeconds).toFixed(3)),
    end: Number((caption.end + startOffsetSeconds).toFixed(3)),
    ...(caption.words
      ? {
          words: caption.words.map((word) => ({
            ...word,
            start: Number((word.start + startOffsetSeconds).toFixed(3)),
            end: Number((word.end + startOffsetSeconds).toFixed(3)),
          })),
        }
      : {}),
  }))
}

export function serializeTranscriberCaptionsToSrt(captions: readonly TranscriberCaption[]): string {
  const cues: SubtitleCue[] = captions.map((caption, index) => ({
    id: caption.id || `cue-${index + 1}`,
    startSeconds: Math.max(0, caption.start),
    endSeconds: Math.max(caption.start + 0.05, caption.end),
    text: caption.text.trim(),
  }))
  return serializeSrt(cues)
}

function cueToCaption(cue: SubtitleCue): TranscriberCaption {
  return {
    id: cue.id,
    start: cue.startSeconds,
    end: cue.endSeconds,
    text: cue.text,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    }
