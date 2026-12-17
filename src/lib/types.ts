export type PackSource =
  | { type: 'gamebanana'; modId: number; fileId: number; url: string }
  | { type: 'zip'; hash: string; fileName: string }
  | { type: 'url'; url: string }
  | { type: 'maker' }

export interface PackLine {
  id: string
  index: number
  name: string // base file name, e.g. 01_brian1
  caption: string
  start: number // seconds in the scene where the line begins
  timestamps: number[]
  characters: string[]
  audioKey: string | null
  imageKey: string | null
  duration: number // seconds of the original line audio
}

export interface Pack {
  id: string
  title: string
  subtitle?: string
  authors: string[]
  iconKey: string | null
  videoKey: string | null
  videoMime: string | null
  backingKey: string | null
  lines: PackLine[]
  characters: string[]
  duration: number
  width?: number
  height?: number
  source: PackSource
  importedAt: number
  sizeBytes: number
  thumbUrl?: string
}

export interface Take {
  id: string
  packId: string
  lineId: string
  blobKey: string
  createdAt: number
  duration: number
  player?: string
  score?: number
  lagMs?: number
}

export type FxPreset = 'none' | 'radio' | 'phone' | 'room' | 'hall' | 'megaphone' | 'underwater' | 'robot'
export const FX_PRESETS: { id: FxPreset; label: string }[] = [
  { id: 'none', label: 'Clean' },
  { id: 'radio', label: 'Radio' },
  { id: 'phone', label: 'Telephone' },
  { id: 'room', label: 'Small room' },
  { id: 'hall', label: 'Big hall' },
  { id: 'megaphone', label: 'Megaphone' },
  { id: 'underwater', label: 'Underwater' },
  { id: 'robot', label: 'Robot' },
]

import type { VoiceParams } from './voiceChanger'

export interface Keyframe {
  t: number // seconds relative to clip start (after trim)
  v: number // linear gain 0..2
}

export interface LineEdit {
  activeTakeId: string | null
  offset: number // seconds; slip relative to line.start
  trimIn: number // seconds trimmed from take head
  trimOut: number // seconds trimmed from take tail
  gainDb: number
  fadeIn: number
  fadeOut: number
  envelope: Keyframe[]
  fx: FxPreset
  /** Character voice applied to this line's take (pitch/formant/rough/tremble/breath). */
  voice?: VoiceParams
  muted: boolean
  pan: number
}

export interface Project {
  packId: string
  lines: Record<string, LineEdit>
  backing: { gainDb: number; muted: boolean; envelope: Keyframe[]; duckDb: number }
  /** 'auto' (default): takes are levelled above the music at mix time. */
  voiceLevel?: 'auto' | 'off'
  /** Default voice per character; copied onto each line's edit (which is what the mixer uses). */
  characterVoices?: Record<string, VoiceParams>
  guideForUnrecorded: boolean
  masterDb: number
  updatedAt: number
}

export const defaultLineEdit = (): LineEdit => ({
  activeTakeId: null,
  offset: 0,
  trimIn: 0,
  trimOut: 0,
  gainDb: 0,
  fadeIn: 0.01,
  fadeOut: 0.03,
  envelope: [],
  fx: 'none',
  muted: false,
  pan: 0,
})

export const defaultProject = (packId: string): Project => ({
  packId,
  lines: {},
  backing: { gainDb: 0, muted: false, envelope: [], duckDb: 6 }, // music dips 6 dB under your takes
  guideForUnrecorded: true,
  masterDb: 0,
  updatedAt: Date.now(),
})
