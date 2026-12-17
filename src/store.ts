import { create } from 'zustand'
import { nanoid } from 'nanoid'
import * as db from './lib/db'
import { importLocalZip, importPackZip, fetchPackZip, type ImportProgress } from './lib/importer'
import { defaultLineEdit, defaultProject, type LineEdit, type Pack, type Project, type Take } from './lib/types'
import type { VoiceParams } from './lib/voiceChanger'
import { defaultMic, type MicSettings } from './lib/recorder'
import { forgetBuffer } from './lib/audio'
import type { CatalogDetail, CatalogFile } from './lib/sources/types'

export type Route = 'library' | 'browse' | 'studio' | 'party' | 'maker' | 'help'

export interface Settings {
  preroll: number
  postroll: number
  beeps: boolean
  guideInEar: boolean
  latencyMs: number
  autoAdvance: boolean
  autoTrim: boolean
  autoAlign: boolean
  studioMode: 'simple' | 'pro'
  autoplayTake: boolean
  settingsVersion: number
  matchLevel: boolean
  showNsfw: boolean
  rhythmo: boolean
  playerName: string
  mic: MicSettings
  loopRecord: boolean
  quietWhileRecording: boolean
  removeBleed: boolean
  cleanTakes: boolean
}

const SETTINGS_KEY = 'dubdub.settings.v1'
const defaultSettings: Settings = {
  preroll: 3,
  postroll: 1,
  beeps: true,
  guideInEar: false,
  latencyMs: 0,
  autoAdvance: true,
  autoTrim: true,
  autoAlign: true,
  studioMode: 'simple',
  autoplayTake: true,
  settingsVersion: 2,
  matchLevel: true,
  showNsfw: false,
  rhythmo: true,
  playerName: '',
  mic: defaultMic,
  loopRecord: false,
  quietWhileRecording: true,
  removeBleed: true,
  cleanTakes: true,
}
const loadSettings = (): Settings => {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    const merged = { ...defaultSettings, ...s, mic: { ...defaultMic, ...(s.mic ?? {}) } }
    if ((s.settingsVersion ?? 1) < 2) {
      // v2: auto-align is the biggest sync win (median error 270 ms -> 0 ms), so it's on for everyone;
      // the simple studio becomes the default view.
      merged.autoAlign = true
      merged.studioMode = 'simple'
      merged.autoplayTake = true
      merged.settingsVersion = 2
    }
    return merged
  } catch {
    return defaultSettings
  }
}

export interface ImportJob {
  key: string
  title: string
  thumb?: string
  progress: ImportProgress
  error?: string
  packId?: string
  modId?: string
}

interface State {
  route: Route
  packs: Pack[]
  pack: Pack | null
  project: Project | null
  takes: Take[]
  lineIndex: number
  characterFilter: string | null
  imports: ImportJob[]
  settings: Settings
  toast: { id: number; text: string; kind?: 'error' | 'ok' } | null
  history: Project[]
  future: Project[]
  editorOpen: boolean
  selectedLineId: string | null
  partyLines: Set<string> | null // when in a party: lines assigned to me

  go(r: Route): void
  notify(text: string, kind?: 'error' | 'ok'): void
  refreshPacks(): Promise<void>
  openPack(id: string, line?: number, navigate?: boolean): Promise<void>
  closePack(): void
  setLine(i: number): void
  setCharacterFilter(c: string | null): void
  importZip(file: File): Promise<Pack | null>
  importCatalog(item: CatalogDetail, file: CatalogFile): Promise<Pack | null>
  importUrl(url: string, title?: string): Promise<Pack | null>
  removeImport(key: string): void
  deletePack(id: string): Promise<void>
  updateLine(lineId: string, patch: Partial<LineEdit>, opts?: { history?: boolean }): void
  updateProject(patch: Partial<Project>, opts?: { history?: boolean }): void
  setCharacterVoice(character: string, voice: VoiceParams): void
  commitHistory(): void
  undo(): void
  redo(): void
  addTake(t: Take, makeActive?: boolean): Promise<void>
  deleteTake(t: Take): Promise<void>
  setSettings(patch: Partial<Settings>): void
  setEditorOpen(v: boolean): void
  selectLine(id: string | null): void
  setPartyLines(s: Set<string> | null): void
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
const saveProject = (p: Project) => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => db.putProject(p), 300)
}

const scheduleDismiss = (key: string) => setTimeout(() => useStore.getState().removeImport(key), 9000)

const routeFromHash = (): Route => {
  const h = location.hash.replace('#/', '').split('?')[0].split('/')[0]
  return (['library', 'browse', 'studio', 'party', 'maker', 'help'] as Route[]).includes(h as Route) ? (h as Route) : 'library'
}

export const useStore = create<State>((set, get) => ({
  route: routeFromHash(),
  packs: [],
  pack: null,
  project: null,
  takes: [],
  lineIndex: 0,
  characterFilter: null,
  imports: [],
  settings: loadSettings(),
  toast: null,
  history: [],
  future: [],
  editorOpen: false,
  selectedLineId: null,
  partyLines: null,

  go(r) {
    const extra = r === 'studio' && get().pack ? `/${encodeURIComponent(get().pack!.id)}` : ''
    if (!location.hash.startsWith(`#/${r}${extra}`)) history.pushState(null, '', `#/${r}${extra}`)
    set({ route: r })
  },
  notify(text, kind) {
    const id = Date.now()
    set({ toast: { id, text, kind } })
    setTimeout(() => get().toast?.id === id && set({ toast: null }), kind === 'error' ? 6000 : 3000)
  },
  async refreshPacks() {
    set({ packs: await db.listPacks() })
  },
  async openPack(id, line = 0, navigate = true) {
    const pack = await db.getPack(id)
    if (!pack) return get().notify('Pack not found in this browser', 'error')
    let project = (await db.getProject(id)) ?? { ...defaultProject(id), voiceLevel: 'auto' as const }
    if (!project.voiceLevel) {
      // Migration: before voice priority, takes stored an automatic level-match gain in gainDb.
      // The mixer now levels takes itself, so reset those to 0 to avoid boosting twice.
      const lines = Object.fromEntries(Object.entries(project.lines).map(([k, e]) => [k, e.activeTakeId ? { ...e, gainDb: 0 } : e]))
      project = { ...project, lines, voiceLevel: 'auto' }
      db.putProject(project)
    }
    const takes = await db.listTakes(id)
    set({ pack, project, takes, lineIndex: Math.min(line, pack.lines.length - 1), history: [], future: [], characterFilter: null, selectedLineId: null })
    if (navigate) {
      history.replaceState(null, '', `#/studio/${encodeURIComponent(id)}`)
      set({ route: 'studio' })
    }
    db.kvSet('lastPack', id)
  },
  closePack() {
    set({ pack: null, project: null, takes: [] })
  },
  setLine(i) {
    const p = get().pack
    if (!p) return
    const idx = Math.max(0, Math.min(p.lines.length - 1, i))
    set({ lineIndex: idx, selectedLineId: p.lines[idx].id })
  },
  setCharacterFilter(c) {
    set({ characterFilter: c })
  },

  async importZip(file) {
    const key = nanoid()
    const job: ImportJob = { key, title: file.name.replace(/\.zip$/i, ''), progress: { phase: 'unzip', progress: 0, message: 'Reading ZIP…' } }
    set({ imports: [...get().imports, job] })
    const upd = (patch: Partial<ImportJob>) => set({ imports: get().imports.map((j) => (j.key === key ? { ...j, ...patch } : j)) })
    try {
      const pack = await importLocalZip(file, (progress) => upd({ progress }))
      upd({ packId: pack.id, title: pack.title })
      await get().refreshPacks()
      scheduleDismiss(key)
      return pack
    } catch (e) {
      upd({ error: (e as Error).message, progress: { phase: 'error', progress: 0, message: (e as Error).message } })
      return null
    }
  },

  async importCatalog(item, file) {
    const key = `${item.source}:${file.id}`
    const existing = get().imports.find((j) => j.key === key && !j.error && j.progress.phase !== 'done')
    if (existing) return null
    const job: ImportJob = { key, modId: item.id, title: item.title, thumb: item.thumb, progress: { phase: 'download', progress: 0, message: 'Starting download…' } }
    set({ imports: [...get().imports.filter((j) => j.key !== key), job] })
    const upd = (patch: Partial<ImportJob>) => set({ imports: get().imports.map((j) => (j.key === key ? { ...j, ...patch } : j)) })
    try {
      const already = await db.getPack(`gb-${file.id}`)
      if (already) {
        upd({ packId: already.id, progress: { phase: 'done', progress: 1, message: 'Already in your library' } })
        return already
      }
      const data = await fetchPackZip(file.downloadUrl, (l, t) =>
        upd({ progress: { phase: 'download', progress: t ? l / t : 0, message: `Downloading ${(l / 1048576).toFixed(1)}${t ? ' / ' + (t / 1048576).toFixed(1) : ''} MB` } }),
      )
      const pack = await importPackZip(
        data,
        { type: 'gamebanana', modId: Number(item.id), fileId: Number(file.id), url: item.url ?? '' },
        { onProgress: (progress) => upd({ progress }), fallbackTitle: item.title, thumbUrl: item.thumb },
      )
      upd({ packId: pack.id, title: pack.title })
      await get().refreshPacks()
      scheduleDismiss(key)
      return pack
    } catch (e) {
      const msg = (e as Error).message
      upd({ error: msg, progress: { phase: 'error', progress: 0, message: msg } })
      return null
    }
  },

  async importUrl(url, title) {
    const key = 'url:' + url
    set({ imports: [...get().imports, { key, title: title ?? url.split('/').pop() ?? 'Pack', progress: { phase: 'download', progress: 0, message: 'Downloading…' } }] })
    const upd = (patch: Partial<ImportJob>) => set({ imports: get().imports.map((j) => (j.key === key ? { ...j, ...patch } : j)) })
    try {
      const data = await fetchPackZip(url, (l: number, t: number) =>
        upd({ progress: { phase: 'download', progress: t ? l / t : 0, message: `Downloading ${(l / 1048576).toFixed(1)} MB` } }),
      )
      const pack = await importPackZip(data, { type: 'url', url }, { onProgress: (progress) => upd({ progress }), fallbackTitle: title })
      upd({ packId: pack.id, title: pack.title })
      await get().refreshPacks()
      scheduleDismiss(key)
      return pack
    } catch (e) {
      upd({ error: (e as Error).message, progress: { phase: 'error', progress: 0, message: (e as Error).message } })
      return null
    }
  },

  removeImport(key) {
    set({ imports: get().imports.filter((j) => j.key !== key) })
  },

  async deletePack(id) {
    await db.deletePack(id)
    if (get().pack?.id === id) set({ pack: null, project: null, takes: [] })
    await get().refreshPacks()
  },

  updateLine(lineId, patch, opts) {
    const p = get().project
    if (!p) return
    if (opts?.history !== false) get().commitHistory()
    const cur = { ...defaultLineEdit(), ...(p.lines[lineId] ?? {}) }
    const next: Project = { ...p, lines: { ...p.lines, [lineId]: { ...cur, ...patch } } }
    set({ project: next })
    saveProject(next)
  },
  updateProject(patch, opts) {
    const p = get().project
    if (!p) return
    if (opts?.history !== false) get().commitHistory()
    const next = { ...p, ...patch }
    set({ project: next })
    saveProject(next)
  },
  setCharacterVoice(character, voice) {
    const p = get().project
    const pack = get().pack
    if (!p || !pack) return
    get().commitHistory()
    const lines = { ...p.lines }
    for (const l of pack.lines)
      if ((l.characters[0] ?? 'Other') === character) lines[l.id] = { ...defaultLineEdit(), ...(lines[l.id] ?? {}), voice }
    const next: Project = { ...p, lines, characterVoices: { ...(p.characterVoices ?? {}), [character]: voice } }
    set({ project: next })
    saveProject(next)
  },
  commitHistory() {
    const p = get().project
    if (!p) return
    set({ history: [...get().history.slice(-99), structuredClone(p)], future: [] })
  },
  undo() {
    const { history, project } = get()
    if (!history.length || !project) return
    const prev = history[history.length - 1]
    set({ project: prev, history: history.slice(0, -1), future: [project, ...get().future] })
    saveProject(prev)
  },
  redo() {
    const { future, project } = get()
    if (!future.length || !project) return
    const nxt = future[0]
    set({ project: nxt, future: future.slice(1), history: [...get().history, project] })
    saveProject(nxt)
  },

  async addTake(t, makeActive = true) {
    await db.putTake(t)
    set({ takes: [...get().takes.filter((x) => x.id !== t.id), t] })
    if (makeActive) {
      const cur = get().project?.lines[t.lineId]
      get().updateLine(t.lineId, { activeTakeId: t.id, ...(cur?.activeTakeId ? {} : {}) })
    }
  },
  async deleteTake(t) {
    await db.deleteTake(t)
    forgetBuffer(t.blobKey)
    const takes = get().takes.filter((x) => x.id !== t.id)
    set({ takes })
    const p = get().project
    if (p?.lines[t.lineId]?.activeTakeId === t.id) {
      const fallback = takes.filter((x) => x.lineId === t.lineId).pop()
      get().updateLine(t.lineId, { activeTakeId: fallback?.id ?? null }, { history: false })
    }
  },

  setSettings(patch) {
    const s = { ...get().settings, ...patch }
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
    set({ settings: s })
  },
  setEditorOpen(v) {
    set({ editorOpen: v })
  },
  selectLine(id) {
    const p = get().pack
    const idx = p?.lines.findIndex((l) => l.id === id) ?? -1
    set({ selectedLineId: id, ...(idx >= 0 ? { lineIndex: idx } : {}) })
  },
  setPartyLines(s) {
    set({ partyLines: s })
  },
}))

window.addEventListener('popstate', () => {
  const r = routeFromHash()
  useStore.setState({ route: r })
  const m = location.hash.match(/^#\/studio\/(.+)$/)
  if (m && useStore.getState().pack?.id !== decodeURIComponent(m[1])) useStore.getState().openPack(decodeURIComponent(m[1]))
})

/** Current line helpers */
export const currentLine = (s: State) => s.pack?.lines[s.lineIndex] ?? null
export const takesFor = (s: State, lineId: string) => s.takes.filter((t) => t.lineId === lineId)
