import type { ImageItem, ShapeItem, TimelineItem, TimelineTrack, TextItem, VideoItem } from '@/types/timeline'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import {
  addItems,
  addKeyframes,
  addTransition,
  moveItems,
  setTracks,
  updateItem,
  useItemsStore,
  useTimelineSettingsStore,
} from '@/features/editor/deps/timeline-store'
import { resolveMediaUrl, useMediaLibraryStore } from '@/features/editor/deps/media-library'
import {
  createDefaultTextItem,
  createOverlayLayerTrack,
} from '@/features/editor/deps/timeline-utils'
import { useSelectionStore } from '@/shared/state/selection'

export interface BatchArrangeMediaOptions {
  clipDurationSec: number
  transitionType: 'none' | 'crossfade'
  zoomEffect: boolean
  shakeEffect: boolean
  zoomMode?: 'pulse' | 'alternating'
}

export interface ApplyEffectToClipsOptions {
  clipIds: string[]
  zoomIntensity: number
  shakeIntensity: number
  alternatingZoom?: boolean
}

export interface BatchAddCaptionsOptions {
  lines: string[]
  stylePreset: 'clean' | 'bold' | 'cinematic'
}

export interface AnimateKeyframesOptions {
  target: 'overlay' | 'selected' | number
  property: 'opacity' | 'scale' | 'x' | 'y'
  startSec: number
  endSec: number
  from: number
  to: number
}

export interface ApplyCutTransitionOptions {
  effectType: 'crossfade' | 'flash' | 'zoom-punch'
  durationSec?: number
}

export interface BeatSyncOverlaysOptions {
  minBeatIntervalSec?: number
  maxBeats?: number
}

export interface BeatSyncOverlaysResult {
  syncedCount: number
  beatCount: number
  mode: 'snapped' | 'placed'
}

function isVisualClip(
  item: TimelineItem,
): item is Extract<TimelineItem, { type: 'video' | 'image' }> {
  return item.type === 'video' || item.type === 'image'
}

function isRenderableItem(item: TimelineItem): boolean {
  return item.type !== 'audio'
}

function clampIntensity(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function findMainVideoTrack(tracks: TimelineTrack[]): TimelineTrack | undefined {
  return tracks
    .filter((track) => track.kind === 'video' && !track.isGroup)
    .sort((left, right) => left.order - right.order)[0]
}

export function applyEffectToClips({
  clipIds,
  zoomIntensity,
  shakeIntensity,
  alternatingZoom = false,
}: ApplyEffectToClipsOptions): number {
  const { items } = useItemsStore.getState()
  const fps = useTimelineSettingsStore.getState().fps
  const idSet = new Set(clipIds)
  const clips = items
    .filter((item) => idSet.has(item.id) && isVisualClip(item))
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))
  const zoom = clampIntensity(zoomIntensity)
  const shake = clampIntensity(shakeIntensity)
  if (clips.length === 0) throw new Error('Select at least one video or image clip for effects.')
  const keyframes: Parameters<typeof addKeyframes>[0] = []

  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index]!
    const start = clip.from
    const end = Math.max(start, start + clip.durationInFrames - 1)
    if (zoom > 0) {
      const baseWidth = clip.transform?.width ?? DEFAULT_PROJECT_WIDTH
      const baseHeight = clip.transform?.height ?? DEFAULT_PROJECT_HEIGHT
      const scale = 1 + zoom * (alternatingZoom ? 0.14 : 0.12)
      const zoomKeyframes = alternatingZoom
        ? index % 2 === 0
          ? [
              { frame: start, value: 1 },
              { frame: end, value: scale },
            ]
          : [
              { frame: start, value: scale },
              { frame: end, value: 1 },
            ]
        : end - start > 1
          ? [
              { frame: start, value: 1 },
              { frame: start + Math.floor((end - start) / 2), value: scale },
              { frame: end, value: 1 },
            ]
          : [
              { frame: start, value: 1 },
              { frame: end, value: scale },
            ]
      keyframes.push(
        ...zoomKeyframes.flatMap(({ frame, value }) => [
          {
            itemId: clip.id,
            property: 'width' as const,
            frame,
            value: baseWidth * value,
            easing: 'ease-in-out' as const,
          },
          {
            itemId: clip.id,
            property: 'height' as const,
            frame,
            value: baseHeight * value,
            easing: 'ease-in-out' as const,
          },
        ]),
      )
    }

    if (shake > 0 && clip.durationInFrames > 2) {
      const originX = clip.transform?.x ?? 0
      const originY = clip.transform?.y ?? 0
      const amplitude = shake * 10
      const step = Math.max(1, Math.round(fps / 8))
      keyframes.push(
        { itemId: clip.id, property: 'x', frame: start, value: originX, easing: 'linear' },
        { itemId: clip.id, property: 'y', frame: start, value: originY, easing: 'linear' },
      )
      for (let frame = start + step; frame < end; frame += step) {
        const offset = (Math.floor((frame - start) / step) % 2 === 0 ? 1 : -1) * amplitude
        keyframes.push(
          { itemId: clip.id, property: 'x', frame, value: originX + offset, easing: 'linear' },
          { itemId: clip.id, property: 'y', frame, value: originY - offset, easing: 'linear' },
        )
      }
      keyframes.push(
        { itemId: clip.id, property: 'x', frame: end, value: originX, easing: 'ease-in-out' },
        { itemId: clip.id, property: 'y', frame: end, value: originY, easing: 'ease-in-out' },
      )
    }
  }

  addKeyframes(keyframes)
  return clips.length
}

export async function batchArrangeMedia({
  clipDurationSec,
  transitionType,
  zoomEffect,
  shakeEffect,
  zoomMode,
}: BatchArrangeMediaOptions): Promise<number> {
  if (!Number.isFinite(clipDurationSec) || clipDurationSec <= 0) {
    throw new Error('Clip duration must be greater than zero.')
  }
  const state = useItemsStore.getState()
  const selection = new Set(useSelectionStore.getState().selectedItemIds)
  const selectedClips = state.items.filter(
    (item): item is VideoItem | ImageItem => selection.has(item.id) && isVisualClip(item),
  )
  const mainTrack = findMainVideoTrack(state.tracks)
  if (!mainTrack) {
    throw new Error('The timeline does not have a video track.')
  }

  const fps = useTimelineSettingsStore.getState().fps
  const durationInFrames = Math.max(1, Math.round(clipDurationSec * fps))
  let clips: Array<VideoItem | ImageItem> =
    selectedClips.length > 0
      ? selectedClips
      : state.items.filter((item): item is VideoItem | ImageItem => isVisualClip(item))
  let createdFromLibrary = false
  if (clips.length === 0) {
    const library = useMediaLibraryStore.getState()
    const selectedMediaIds = new Set(library.selectedMediaIds)
    const availableMedia = library.mediaItems.filter(
      (media) => media.mimeType.startsWith('video/') || media.mimeType.startsWith('image/'),
    )
    const selectedMedia = availableMedia.filter((media) => selectedMediaIds.has(media.id))
    const sourceMedia = selectedMedia.length > 0 ? selectedMedia : availableMedia
    if (sourceMedia.length === 0) {
      throw new Error('Import video or image media before arranging the timeline.')
    }

    clips = await Promise.all(
      sourceMedia.map(async (media): Promise<VideoItem | ImageItem> => {
        const src = await resolveMediaUrl(media.id)
        if (!src) throw new Error(`Could not load imported media "${media.fileName}".`)
        const base = {
          id: crypto.randomUUID(),
          trackId: mainTrack.id,
          from: 0,
          durationInFrames,
          label: media.fileName,
          src,
          mediaId: media.id,
          sourceWidth: media.width,
          sourceHeight: media.height,
        }
        if (media.mimeType.startsWith('video/')) {
          const sourceFps = media.fps > 0 ? media.fps : fps
          const sourceDuration = Math.max(
            1,
            Math.round((media.duration || clipDurationSec) * sourceFps),
          )
          return {
            ...base,
            type: 'video',
            sourceStart: 0,
            sourceEnd: sourceDuration,
            sourceDuration,
            sourceFps,
          }
        }
        return { ...base, type: 'image' }
      }),
    )
    createdFromLibrary = true
  }
  clips = clips
    .slice()
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))
  const updates = clips.map((clip, index) => ({
    id: clip.id,
    from: index * durationInFrames,
    trackId: mainTrack.id,
  }))
  if (createdFromLibrary) addItems(clips)
  else for (const clip of clips) updateItem(clip.id, { durationInFrames })
  moveItems(updates)

  const useAlternatingZoom =
    zoomMode === 'alternating' || (zoomMode === undefined && zoomEffect && shakeEffect && clips.length > 1)
  if (zoomEffect || shakeEffect) {
    applyEffectToClips({
      clipIds: clips.map((clip) => clip.id),
      zoomIntensity: zoomEffect ? (useAlternatingZoom ? 0.7 : 0.5) : 0,
      shakeIntensity: shakeEffect ? (useAlternatingZoom ? 0.35 : 0.25) : 0,
      alternatingZoom: useAlternatingZoom,
    })
  }
  if (transitionType === 'crossfade') {
    for (let index = 0; index < clips.length - 1; index += 1) {
      addTransition(
        clips[index]!.id,
        clips[index + 1]!.id,
        'crossfade',
        Math.max(1, Math.round(fps / 2)),
      )
    }
  }
  return clips.length
}

export function batchAddCaptions({ lines, stylePreset }: BatchAddCaptionsOptions): number {
  const cleanLines = lines.map((line) => line.trim()).filter(Boolean)
  if (cleanLines.length === 0) throw new Error('Provide at least one caption line.')

  const state = useItemsStore.getState()
  const tracks = state.tracks
  const mainTrack = findMainVideoTrack(tracks)
  if (!mainTrack) throw new Error('The timeline does not have a video track for captions.')
  const overlay = createOverlayLayerTrack({ tracks, activeTrackId: mainTrack.id })
  if (!overlay) throw new Error('Could not create a caption track.')
  setTracks(overlay.tracks)

  const fps = useTimelineSettingsStore.getState().fps
  const captions: TextItem[] = cleanLines.map((text, index) => {
    const item = createDefaultTextItem({
      trackId: overlay.trackId,
      from: index * fps * 3,
      durationInFrames: fps * 3,
      canvasWidth: DEFAULT_PROJECT_WIDTH,
      canvasHeight: DEFAULT_PROJECT_HEIGHT,
      fps,
      text,
      label: 'AI Caption',
    })
    const presetStyle =
      stylePreset === 'cinematic'
        ? { fontFamily: 'Georgia', fontSize: 64, color: '#fff3d6' }
        : stylePreset === 'bold'
          ? { fontWeight: 'bold' as const, fontSize: 68, color: '#ffffff' }
          : { fontWeight: 'bold' as const, fontSize: 58, color: '#ffffff' }
    return {
      ...item,
      ...presetStyle,
      textRole: 'caption',
      transform: {
        ...item.transform,
        y: DEFAULT_PROJECT_HEIGHT * 0.32,
      },
    }
  })
  addItems(captions)
  return captions.length
}

export function animateKeyframes({
  target,
  property,
  startSec,
  endSec,
  from,
  to,
}: AnimateKeyframesOptions): number {
  const state = useItemsStore.getState()
  const fps = useTimelineSettingsStore.getState().fps
  const startFrame = Math.max(0, Math.round(startSec * fps))
  const endFrame = Math.max(startFrame, Math.round(endSec * fps))

  let targets: TimelineItem[] = []
  if (target === 'selected') {
    const selected = new Set(useSelectionStore.getState().selectedItemIds)
    targets = state.items.filter((item) => selected.has(item.id) && isRenderableItem(item))
    if (targets.length === 0) {
      throw new Error('Select at least one timeline clip before animating keyframes.')
    }
  } else if (target === 'overlay') {
    const mainTrack = findMainVideoTrack(state.tracks)
    const audioTrackIds = new Set(
      state.tracks.filter((track) => track.kind === 'audio').map((track) => track.id),
    )
    const overlayClips = state.items.filter(
      (item) =>
        isRenderableItem(item) &&
        !audioTrackIds.has(item.trackId) &&
        (!mainTrack || item.trackId !== mainTrack.id),
    )
    const candidates =
      overlayClips.length > 0
        ? overlayClips
        : state.items.filter(
            (item) => item.type === 'text' || item.type === 'shape' || item.type === 'lottie',
          )
    if (candidates.length === 0) {
      throw new Error('No overlay clips found on the timeline.')
    }
    const overlapping = candidates.filter(
      (item) => item.from <= endFrame && item.from + item.durationInFrames >= startFrame,
    )
    targets = overlapping.length > 0 ? overlapping : candidates
  } else {
    const ordered = state.items
      .filter(isRenderableItem)
      .slice()
      .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))
    const clip = ordered[target]
    if (!clip) {
      throw new Error(`Clip index ${target} was not found on the timeline.`)
    }
    targets = [clip]
  }

  const keyframes: Parameters<typeof addKeyframes>[0] = []
  for (const clip of targets) {
    if (property === 'opacity') {
      const usePercentScale = Math.max(Math.abs(from), Math.abs(to)) > 1
      const fromOpacity = clamp(usePercentScale ? from / 100 : from, 0, 1)
      const toOpacity = clamp(usePercentScale ? to / 100 : to, 0, 1)
      if (endFrame > startFrame) {
        keyframes.push({
          itemId: clip.id,
          property: 'opacity',
          frame: startFrame,
          value: fromOpacity,
          easing: 'ease-in-out',
        })
      }
      keyframes.push({
        itemId: clip.id,
        property: 'opacity',
        frame: endFrame,
        value: toOpacity,
        easing: 'ease-in-out',
      })
      continue
    }

    if (property === 'scale') {
      const baseWidth = clip.transform?.width ?? DEFAULT_PROJECT_WIDTH
      const baseHeight = clip.transform?.height ?? DEFAULT_PROJECT_HEIGHT
      if (endFrame > startFrame) {
        keyframes.push(
          {
            itemId: clip.id,
            property: 'width',
            frame: startFrame,
            value: baseWidth * from,
            easing: 'ease-in-out',
          },
          {
            itemId: clip.id,
            property: 'height',
            frame: startFrame,
            value: baseHeight * from,
            easing: 'ease-in-out',
          },
        )
      }
      keyframes.push(
        {
          itemId: clip.id,
          property: 'width',
          frame: endFrame,
          value: baseWidth * to,
          easing: 'ease-in-out',
        },
        {
          itemId: clip.id,
          property: 'height',
          frame: endFrame,
          value: baseHeight * to,
          easing: 'ease-in-out',
        },
      )
      continue
    }

    if (endFrame > startFrame) {
      keyframes.push({
        itemId: clip.id,
        property,
        frame: startFrame,
        value: from,
        easing: 'ease-in-out',
      })
    }
    keyframes.push({
      itemId: clip.id,
      property,
      frame: endFrame,
      value: to,
      easing: 'ease-in-out',
    })
  }

  addKeyframes(keyframes)
  return targets.length
}

export function applyCutTransition({
  effectType,
  durationSec = 0.4,
}: ApplyCutTransitionOptions): number {
  const state = useItemsStore.getState()
  const fps = useTimelineSettingsStore.getState().fps
  const mainTrack = findMainVideoTrack(state.tracks)
  if (!mainTrack) {
    throw new Error('The timeline does not have a main video track.')
  }

  const clips = state.items
    .filter((item) => item.trackId === mainTrack.id && isVisualClip(item))
    .slice()
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))
  if (clips.length < 2) {
    throw new Error('Add at least two clips on the main track to apply cut transitions.')
  }

  const clampedDuration = clamp(durationSec, 0.05, 5)
  const transitionFrames = Math.max(2, Math.round(clampedDuration * fps))

  if (effectType === 'crossfade') {
    let applied = 0
    for (let index = 0; index < clips.length - 1; index += 1) {
      const left = clips[index]!
      const right = clips[index + 1]!
      const leftEnd = left.from + left.durationInFrames
      if (Math.abs(right.from - leftEnd) <= 1) {
        if (right.from !== leftEnd) {
          moveItems([{ id: right.id, from: leftEnd, trackId: mainTrack.id }])
        }
        const safeFrames = Math.max(
          1,
          Math.min(
            transitionFrames,
            Math.floor(left.durationInFrames / 2),
            Math.floor(right.durationInFrames / 2),
          ),
        )
        addTransition(left.id, right.id, 'crossfade', safeFrames)
        applied += 1
      }
    }
    if (applied === 0) {
      throw new Error('Clips on the main track must touch at a cut point for crossfades.')
    }
    return applied
  }

  if (effectType === 'flash') {
    const overlay = createOverlayLayerTrack({
      tracks: state.tracks,
      activeTrackId: mainTrack.id,
    })
    if (!overlay) {
      throw new Error('Could not create an overlay track for flash cuts.')
    }
    setTracks(overlay.tracks)

    const halfFrames = Math.max(1, Math.round(transitionFrames / 2))
    const flashItems: ShapeItem[] = []
    const keyframes: Parameters<typeof addKeyframes>[0] = []

    for (let index = 0; index < clips.length - 1; index += 1) {
      const cutFrame = clips[index + 1]!.from
      const flashStart = Math.max(0, cutFrame - halfFrames)
      const flashDuration = Math.max(3, halfFrames * 2 + 1)
      const flashEnd = flashStart + flashDuration - 1
      const flashId = crypto.randomUUID()

      flashItems.push({
        id: flashId,
        trackId: overlay.trackId,
        from: flashStart,
        durationInFrames: flashDuration,
        label: 'Flash Cut',
        type: 'shape',
        shapeType: 'rectangle',
        fillColor: '#ffffff',
        fillEnabled: true,
        strokeEnabled: false,
        transform: {
          x: 0,
          y: 0,
          width: DEFAULT_PROJECT_WIDTH,
          height: DEFAULT_PROJECT_HEIGHT,
          rotation: 0,
          opacity: 0,
        },
      })

      keyframes.push(
        { itemId: flashId, property: 'opacity', frame: flashStart, value: 0, easing: 'ease-out' },
        { itemId: flashId, property: 'opacity', frame: cutFrame, value: 0.95, easing: 'ease-in' },
        { itemId: flashId, property: 'opacity', frame: flashEnd, value: 0, easing: 'ease-out' },
      )
    }

    addItems(flashItems)
    addKeyframes(keyframes)
    return flashItems.length
  }

  const halfFrames = Math.max(2, Math.round(transitionFrames / 2))
  const punchScale = 1.16
  const keyframes: Parameters<typeof addKeyframes>[0] = []

  for (let index = 0; index < clips.length - 1; index += 1) {
    const left = clips[index]!
    const right = clips[index + 1]!
    const leftW = left.transform?.width ?? DEFAULT_PROJECT_WIDTH
    const leftH = left.transform?.height ?? DEFAULT_PROJECT_HEIGHT
    const leftEnd = Math.max(left.from, left.from + left.durationInFrames - 1)
    const leftPunchStart = Math.max(left.from, leftEnd - halfFrames)

    if (leftEnd > leftPunchStart) {
      keyframes.push(
        {
          itemId: left.id,
          property: 'width',
          frame: leftPunchStart,
          value: leftW,
          easing: 'ease-in',
        },
        {
          itemId: left.id,
          property: 'height',
          frame: leftPunchStart,
          value: leftH,
          easing: 'ease-in',
        },
      )
    }
    keyframes.push(
      {
        itemId: left.id,
        property: 'width',
        frame: leftEnd,
        value: leftW * punchScale,
        easing: 'ease-in',
      },
      {
        itemId: left.id,
        property: 'height',
        frame: leftEnd,
        value: leftH * punchScale,
        easing: 'ease-in',
      },
    )

    const rightW = right.transform?.width ?? DEFAULT_PROJECT_WIDTH
    const rightH = right.transform?.height ?? DEFAULT_PROJECT_HEIGHT
    const rightEnd = Math.max(right.from, right.from + right.durationInFrames - 1)
    const rightPunchEnd = Math.min(rightEnd, right.from + halfFrames)

    keyframes.push(
      {
        itemId: right.id,
        property: 'width',
        frame: right.from,
        value: rightW * punchScale,
        easing: 'ease-out',
      },
      {
        itemId: right.id,
        property: 'height',
        frame: right.from,
        value: rightH * punchScale,
        easing: 'ease-out',
      },
    )
    if (rightPunchEnd > right.from) {
      keyframes.push(
        {
          itemId: right.id,
          property: 'width',
          frame: rightPunchEnd,
          value: rightW,
          easing: 'ease-out',
        },
        {
          itemId: right.id,
          property: 'height',
          frame: rightPunchEnd,
          value: rightH,
          easing: 'ease-out',
        },
      )
    }
  }

  addKeyframes(keyframes)
  return clips.length - 1
}

async function detectAudioBeatTimesSec(
  audioSrc: string,
  minBeatIntervalSec: number,
): Promise<number[]> {
  const response = await fetch(audioSrc)
  if (!response.ok) {
    throw new Error('Could not read the active audio track for beat detection.')
  }
  const arrayBuffer = await response.arrayBuffer()
  const OfflineCtx =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext
  if (!OfflineCtx) {
    throw new Error('Web Audio OfflineAudioContext is not available in this environment.')
  }

  const decodeCtx = new OfflineCtx(1, 1, 22050)
  const decoded = await decodeCtx.decodeAudioData(arrayBuffer)
  const sampleRate = 22050
  const totalSamples = Math.max(1, Math.ceil(decoded.duration * sampleRate))
  const offlineCtx = new OfflineCtx(1, totalSamples, sampleRate)
  const source = offlineCtx.createBufferSource()
  source.buffer = decoded

  const lowPass = offlineCtx.createBiquadFilter()
  lowPass.type = 'lowpass'
  lowPass.frequency.value = 180
  lowPass.Q.value = 0.8

  source.connect(lowPass)
  lowPass.connect(offlineCtx.destination)
  source.start(0)

  const rendered = await offlineCtx.startRendering()
  const channelData = rendered.getChannelData(0)
  const hopSamples = Math.max(1, Math.round(sampleRate * 0.02))
  const windowCount = Math.floor(channelData.length / hopSamples)
  if (windowCount < 3) return []

  const energies = new Float32Array(windowCount)
  let maxEnergy = 0
  for (let win = 0; win < windowCount; win += 1) {
    const start = win * hopSamples
    let sumSq = 0
    for (let offset = 0; offset < hopSamples; offset += 1) {
      const sample = channelData[start + offset]!
      sumSq += sample * sample
    }
    const rms = Math.sqrt(sumSq / hopSamples)
    energies[win] = rms
    if (rms > maxEnergy) maxEnergy = rms
  }

  if (maxEnergy <= 1e-5) return []

  const pickPeaks = (multiplier: number): number[] => {
    const radius = 20
    const peaks: number[] = []
    let lastBeatSec = -minBeatIntervalSec

    for (let win = 1; win < windowCount - 1; win += 1) {
      const current = energies[win]!
      if (current < energies[win - 1]! || current < energies[win + 1]!) continue
      if (current <= maxEnergy * 0.08) continue

      const left = Math.max(0, win - radius)
      const right = Math.min(windowCount - 1, win + radius)
      let sum = 0
      for (let idx = left; idx <= right; idx += 1) {
        sum += energies[idx]!
      }
      const localAvg = sum / (right - left + 1)
      if (current <= localAvg * multiplier) continue

      const timeSec = (win * hopSamples) / sampleRate
      if (timeSec - lastBeatSec >= minBeatIntervalSec) {
        peaks.push(timeSec)
        lastBeatSec = timeSec
      }
    }
    return peaks
  }

  const primary = pickPeaks(1.35)
  if (primary.length >= 2) return primary
  return pickPeaks(1.16)
}

export async function beatSyncOverlays({
  minBeatIntervalSec = 0.35,
  maxBeats = 48,
}: BeatSyncOverlaysOptions = {}): Promise<BeatSyncOverlaysResult> {
  const state = useItemsStore.getState()
  const fps = useTimelineSettingsStore.getState().fps
  const mainTrack = findMainVideoTrack(state.tracks)
  const mutedTrackIds = new Set(
    state.tracks.filter((track) => track.muted).map((track) => track.id),
  )

  const timelineAudio = state.items
    .filter(
      (item): item is TimelineItem & { src: string } =>
        item.type === 'audio' && !mutedTrackIds.has(item.trackId) && typeof item.src === 'string',
    )
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))[0]

  const timelineVideoAudio = state.items
    .filter(
      (item): item is VideoItem =>
        item.type === 'video' &&
        !item.embeddedAudioMuted &&
        !mutedTrackIds.has(item.trackId) &&
        Boolean(item.audioSrc || item.src),
    )
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))[0]

  let audioSrc: string | null =
    timelineAudio?.src ?? timelineVideoAudio?.audioSrc ?? timelineVideoAudio?.src ?? null
  const sourceItem: TimelineItem | undefined = timelineAudio ?? timelineVideoAudio

  if (!audioSrc) {
    const library = useMediaLibraryStore.getState()
    const audioAsset = library.mediaItems.find((media) => media.mimeType.startsWith('audio/'))
    if (audioAsset) {
      audioSrc = await resolveMediaUrl(audioAsset.id)
    }
  }

  if (!audioSrc) {
    throw new Error('Add an audio track or video with sound before beat-syncing overlays.')
  }

  const beatTimesSec = await detectAudioBeatTimesSec(
    audioSrc,
    clamp(minBeatIntervalSec, 0.1, 10),
  )
  const beatFrameSet = new Set<number>()

  if (sourceItem) {
    const srcFps = sourceItem.sourceFps && sourceItem.sourceFps > 0 ? sourceItem.sourceFps : fps
    const srcStartSec = (sourceItem.sourceStart ?? 0) / srcFps
    const speed = sourceItem.speed && sourceItem.speed > 0 ? sourceItem.speed : 1
    const clipStartSec = sourceItem.from / fps
    const clipEndSec = (sourceItem.from + sourceItem.durationInFrames) / fps

    for (const beatSec of beatTimesSec) {
      const timelineSec = clipStartSec + (beatSec - srcStartSec) / speed
      if (timelineSec >= clipStartSec && timelineSec < clipEndSec) {
        beatFrameSet.add(Math.max(0, Math.round(timelineSec * fps)))
      }
    }
  } else {
    for (const beatSec of beatTimesSec) {
      beatFrameSet.add(Math.max(0, Math.round(beatSec * fps)))
    }
  }

  const beatFrames = Array.from(beatFrameSet)
    .sort((left, right) => left - right)
    .slice(0, clamp(maxBeats, 1, 100))

  if (beatFrames.length === 0) {
    throw new Error('No distinct beat peaks were detected in the active audio track.')
  }

  const audioTrackIds = new Set(
    state.tracks.filter((track) => track.kind === 'audio').map((track) => track.id),
  )
  const overlayItems = state.items
    .filter(
      (item) =>
        isRenderableItem(item) &&
        !audioTrackIds.has(item.trackId) &&
        (!mainTrack || item.trackId !== mainTrack.id),
    )
    .slice()
    .sort((left, right) => left.from - right.from || left.id.localeCompare(right.id))

  if (overlayItems.length > 0) {
    let nextBeatIdx = 0
    const assignments: Array<{ item: TimelineItem; targetFrame: number }> = []

    for (let index = 0; index < overlayItems.length; index += 1) {
      const item = overlayItems[index]!
      if (index < beatFrames.length && beatFrames.length >= overlayItems.length) {
        const remainingItems = overlayItems.length - index
        const maxAllowedIdx = beatFrames.length - remainingItems
        let bestIdx = nextBeatIdx
        let bestDist = Math.abs(beatFrames[bestIdx]! - item.from)
        for (let idx = nextBeatIdx + 1; idx <= maxAllowedIdx; idx += 1) {
          const dist = Math.abs(beatFrames[idx]! - item.from)
          if (dist < bestDist) {
            bestDist = dist
            bestIdx = idx
          }
        }
        assignments.push({ item, targetFrame: beatFrames[bestIdx]! })
        nextBeatIdx = bestIdx + 1
      } else {
        assignments.push({ item, targetFrame: beatFrames[index % beatFrames.length]! })
      }
    }

    moveItems(
      assignments.map(({ item, targetFrame }) => ({
        id: item.id,
        from: targetFrame,
        trackId: item.trackId,
      })),
    )

    for (let index = 0; index < assignments.length - 1; index += 1) {
      const current = assignments[index]!
      const next = assignments[index + 1]!
      if (
        current.item.trackId === next.item.trackId &&
        current.targetFrame + current.item.durationInFrames > next.targetFrame
      ) {
        const clampedDuration = Math.max(2, next.targetFrame - current.targetFrame)
        updateItem(current.item.id, { durationInFrames: clampedDuration })
      }
    }

    return { syncedCount: overlayItems.length, beatCount: beatFrames.length, mode: 'snapped' }
  }

  const anchorTrackId = mainTrack?.id ?? state.tracks[0]?.id
  if (!anchorTrackId) {
    throw new Error('The timeline does not have a track for beat-synced overlays.')
  }
  const overlay = createOverlayLayerTrack({
    tracks: state.tracks,
    activeTrackId: anchorTrackId,
  })
  if (!overlay) {
    throw new Error('Could not create an overlay track for beat-synced clips.')
  }
  setTracks(overlay.tracks)

  const library = useMediaLibraryStore.getState()
  const selectedMediaIds = new Set(library.selectedMediaIds)
  const selectedVisualMedia = library.mediaItems.filter(
    (media) =>
      selectedMediaIds.has(media.id) &&
      (media.mimeType.startsWith('image/') || media.mimeType.startsWith('video/')),
  )

  if (selectedVisualMedia.length > 0) {
    const placementCount = Math.min(selectedVisualMedia.length, beatFrames.length)
    const created: Array<VideoItem | ImageItem> = []
    for (let index = 0; index < placementCount; index += 1) {
      const media = selectedVisualMedia[index]!
      const src = await resolveMediaUrl(media.id)
      if (!src) continue
      const beatFrom = beatFrames[index]!
      const nextBeat = beatFrames[index + 1]
      const durationInFrames =
        nextBeat !== undefined
          ? Math.max(4, nextBeat - beatFrom)
          : Math.max(4, Math.round(fps * 1.5))

      const base = {
        id: crypto.randomUUID(),
        trackId: overlay.trackId,
        from: beatFrom,
        durationInFrames,
        label: media.fileName,
        src,
        mediaId: media.id,
        sourceWidth: media.width,
        sourceHeight: media.height,
        transform: {
          x: 0,
          y: 0,
          width: Math.round(DEFAULT_PROJECT_WIDTH * 0.45),
          height: Math.round(DEFAULT_PROJECT_HEIGHT * 0.45),
          rotation: 0,
          opacity: 1,
        },
      }
      if (media.mimeType.startsWith('video/')) {
        const sourceFps = media.fps > 0 ? media.fps : fps
        const sourceDuration = Math.max(1, Math.round((media.duration || 1.5) * sourceFps))
        created.push({
          ...base,
          type: 'video',
          sourceStart: 0,
          sourceEnd: sourceDuration,
          sourceDuration,
          sourceFps,
        })
      } else {
        created.push({ ...base, type: 'image' })
      }
    }

    if (created.length > 0) {
      addItems(created)
      return { syncedCount: created.length, beatCount: beatFrames.length, mode: 'placed' }
    }
  }

  const pulseDuration = Math.max(4, Math.round(fps * 0.16))
  const pulseItems: ShapeItem[] = []
  const pulseKeyframes: Parameters<typeof addKeyframes>[0] = []

  for (let index = 0; index < beatFrames.length; index += 1) {
    const beatFrame = beatFrames[index]!
    const nextBeat = beatFrames[index + 1]
    const dur =
      nextBeat !== undefined
        ? Math.max(3, Math.min(pulseDuration, nextBeat - beatFrame))
        : pulseDuration
    const pulseId = crypto.randomUUID()
    pulseItems.push({
      id: pulseId,
      trackId: overlay.trackId,
      from: beatFrame,
      durationInFrames: dur,
      label: `Beat ${index + 1}`,
      type: 'shape',
      shapeType: 'rectangle',
      fillColor: '#ffffff',
      fillEnabled: true,
      strokeEnabled: false,
      transform: {
        x: 0,
        y: 0,
        width: DEFAULT_PROJECT_WIDTH,
        height: DEFAULT_PROJECT_HEIGHT,
        rotation: 0,
        opacity: 0.35,
      },
    })
    pulseKeyframes.push(
      { itemId: pulseId, property: 'opacity', frame: beatFrame, value: 0.35, easing: 'ease-out' },
      {
        itemId: pulseId,
        property: 'opacity',
        frame: beatFrame + dur - 1,
        value: 0,
        easing: 'ease-out',
      },
    )
  }

  addItems(pulseItems)
  addKeyframes(pulseKeyframes)
  return { syncedCount: pulseItems.length, beatCount: beatFrames.length, mode: 'placed' }
          }
