/**
 * Choicer Voicer / GameBanana "Dub Mode" pack format:
 *   <Pack Folder>/
 *     _pack_info.ini        [data] title= subtitle= icon= authors=[...]
 *     _backing_track.ogg    music+fx with dialogue removed (optional)
 *     dub_video.ogv         the scene (Theora, no audio)
 *     NN_name.ini           [data] caption= image= dub_timestamps=[s] dub_characters=[...]
 *     NN_name.ogg           original line audio
 *     NN_name.png | image=  still image for the line (optional)
 */
import { strToU8, zipSync } from 'fflate'

export type IniData = Record<string, unknown>

export function parseIni(text: string): IniData {
  const out: IniData = {}
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim()
    out[key] = parseValue(val)
  }
  return out
}

/** Parse a loose array like [05.865, 'Buzz', "Woody"] that isn't valid JSON. */
function looseArray(v: string): unknown[] {
  const inner = v.trim().replace(/^\[|\]$/g, '')
  const out: unknown[] = []
  const re = /\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,]+)\s*(?:,|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(inner)) && m[0]) {
    const t = m[1].trim()
    if (!t) continue
    if (/^-?\d*\.?\d+(e-?\d+)?$/i.test(t)) out.push(Number(t))
    else if (t.startsWith('"')) {
      try {
        out.push(JSON.parse(t))
      } catch {
        out.push(t.slice(1, -1))
      }
    } else out.push(t.replace(/^'|'$/g, ''))
  }
  return out
}

function parseValue(v: string): unknown {
  if (v.startsWith('[') || v.startsWith('{')) {
    try {
      return JSON.parse(v)
    } catch {
      if (v.startsWith('[')) return looseArray(v)
      return v
    }
  }
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v)
    } catch {
      return v.slice(1, -1)
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v)
  if (v === 'true' || v === 'false') return v === 'true'
  return v
}

const iniStr = (v: unknown) => JSON.stringify(String(v ?? ''))

export interface RawPackFiles {
  /** path (relative to pack root, lowercased basename lookup is supported) -> bytes */
  files: Map<string, Uint8Array>
}

export interface ParsedLine {
  name: string
  caption: string
  timestamps: number[]
  characters: string[]
  audioPath: string | null
  imagePath: string | null
}

export interface ParsedPack {
  title: string
  subtitle?: string
  authors: string[]
  iconPath: string | null
  characterOrder: string[]
  videoPath: string | null
  backingPath: string | null
  lines: ParsedLine[]
}

/** Strip a single common top-level folder, ignore __MACOSX etc. */
export function normalizeEntries(entries: Record<string, Uint8Array>): Map<string, Uint8Array> {
  const keys = Object.keys(entries).filter(
    (k) => !k.endsWith('/') && !k.startsWith('__MACOSX') && !k.split('/').some((p) => p.startsWith('._')) && !k.endsWith('.DS_Store'),
  )
  // find the folder that contains _pack_info.ini or the most .ini files
  const infoKey = keys.find((k) => k.split('/').pop()?.toLowerCase() === '_pack_info.ini')
  let root = ''
  if (infoKey) root = infoKey.slice(0, infoKey.length - '_pack_info.ini'.length)
  else {
    const counts = new Map<string, number>()
    for (const k of keys)
      if (/\.(ini|txt)$/i.test(k)) {
        const dir = k.slice(0, k.lastIndexOf('/') + 1)
        counts.set(dir, (counts.get(dir) ?? 0) + 1)
      }
    root = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  }
  const m = new Map<string, Uint8Array>()
  for (const k of keys) if (k.startsWith(root)) m.set(k.slice(root.length), entries[k])
  return m
}

export function parsePack(files: Map<string, Uint8Array>, fallbackTitle: string): ParsedPack {
  const dec = new TextDecoder()
  const lower = new Map<string, string>()
  for (const k of files.keys()) lower.set(k.toLowerCase(), k)
  const find = (name: string | undefined | null) => (name ? (lower.get(String(name).toLowerCase()) ?? null) : null)

  const infoPath = find('_pack_info.ini')
  const info = infoPath ? parseIni(dec.decode(files.get(infoPath)!)) : {}

  const videoPath =
    find(String(info.video ?? '')) ??
    find('dub_video.ogv') ??
    find('dub_video.webm') ??
    find('dub_video.mp4') ??
    [...files.keys()].find((k) => /\.(ogv|webm|mp4|mov)$/i.test(k) && !k.includes('/')) ??
    null
  const backingPath =
    find(String(info.backing_track ?? '')) ?? find('_backing_track.ogg') ?? find('_backing_track.wav') ?? find('_backing_track.mp3') ?? null

  const lines: ParsedLine[] = []
  const iniKeys = [...files.keys()]
    .filter((k) => /\.(ini|txt)$/i.test(k) && !k.split('/').pop()!.startsWith('_') && !/readme|license|credits/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  for (const k of iniKeys) {
    const text = dec.decode(files.get(k)!)
    if (k.toLowerCase().endsWith('.txt') && !/^\s*(caption|dub_timestamps|dub_characters)\s*=/m.test(text)) continue
    const d = parseIni(text)
    const base = k.slice(0, -4)
    const audioPath =
      find(String(d.audio ?? '')) ?? find(base + '.ogg') ?? find(base + '.wav') ?? find(base + '.mp3') ?? find(base + '.m4a') ?? find(base + '.opus') ?? find(base + '.oga') ?? null
    const imagePath =
      find(String(d.image ?? '')) ?? find(base + '.png') ?? find(base + '.jpg') ?? find(base + '.jpeg') ?? find(base + '.webp') ?? null
    const rawTs = d.dub_timestamps ?? d.timestamp ?? d.start
    const ts = (Array.isArray(rawTs) ? rawTs : rawTs != null && rawTs !== '' ? [rawTs] : []).map(Number).filter((n) => isFinite(n) && n >= 0)
    const chars = Array.isArray(d.dub_characters) ? d.dub_characters.map(String) : d.dub_characters ? [String(d.dub_characters)] : []
    if (!audioPath && !ts.length) continue
    lines.push({
      name: base.split('/').pop()!,
      caption: String(d.caption ?? d.text ?? '').trim(),
      timestamps: ts.filter((n) => isFinite(n)),
      characters: chars,
      audioPath,
      imagePath,
    })
  }

  const authors = Array.isArray(info.authors) ? info.authors.map(String) : info.authors ? [String(info.authors)] : []
  return {
    title: String(info.title ?? fallbackTitle),
    subtitle: info.subtitle ? String(info.subtitle) : undefined,
    authors,
    iconPath: find(String(info.icon ?? '')) ?? find('icon.png') ?? null,
    characterOrder: Array.isArray(info.preselected_dub_characters) ? info.preselected_dub_characters.map(String) : [],
    videoPath,
    backingPath,
    lines,
  }
}

/** Build a GameBanana-compatible pack ZIP (used by the Pack Maker). */
export function buildPackZip(p: {
  title: string
  subtitle?: string
  authors: string[]
  icon?: { name: string; data: Uint8Array }
  video?: { name: string; data: Uint8Array }
  backing?: { name: string; data: Uint8Array }
  lines: { name: string; caption: string; start: number; characters: string[]; audio: { ext: string; data: Uint8Array }; image?: { ext: string; data: Uint8Array } }[]
}) {
  const folder = p.title.replace(/[\\/:*?"<>|]+/g, '').trim() || 'My Pack'
  const f: Record<string, Uint8Array> = {}
  const put = (n: string, d: Uint8Array) => (f[`${folder}/${n}`] = d)
  put(
    '_pack_info.ini',
    strToU8(
      `[data]\n\ntitle=${iniStr(p.title)}\n${p.subtitle ? `subtitle=${iniStr(p.subtitle)}\n` : ''}${p.icon ? `icon=${iniStr(p.icon.name)}\n` : ''}authors=${JSON.stringify(p.authors)}\n`,
    ),
  )
  if (p.icon) put(p.icon.name, p.icon.data)
  if (p.video) put(p.video.name, p.video.data)
  if (p.backing) put(p.backing.name, p.backing.data)
  for (const l of p.lines) {
    put(
      `${l.name}.ini`,
      strToU8(
        `[data]\n\ncaption=${iniStr(l.caption)}\ndub_timestamps=[${+l.start.toFixed(3)}]\ndub_characters=${JSON.stringify(l.characters)}\n`,
      ),
    )
    put(`${l.name}.${l.audio.ext}`, l.audio.data)
    if (l.image) put(`${l.name}.${l.image.ext}`, l.image.data)
  }
  return zipSync(f, { level: 0 })
}
