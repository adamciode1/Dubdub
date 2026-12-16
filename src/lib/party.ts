/**
 * Dub-together rooms over WebRTC (PeerJS). The host is the hub: guests connect to the host,
 * the host relays state, takes and reactions. No backend to run; takes never touch a server.
 */
import Peer, { type DataConnection } from 'peerjs'
import { create } from 'zustand'
import { nanoid } from 'nanoid'
import { useStore } from '../store'
import { getFile, putFile, putTake, getPack } from './db'
import { engine } from './engine'
import { forgetBuffer } from './audio'
import type { Pack, Take } from './types'

export interface PartyPlayer {
  id: string
  name: string
  roles: string[]
  done: number
  assigned: number
  host: boolean
  ready: boolean
}

export interface PartyPackRef {
  packId: string
  title: string
  lineCount: number
  characters: string[]
  thumb?: string
  source: Pack['source']
}

type Status = 'idle' | 'connecting' | 'lobby' | 'recording' | 'premiere' | 'voting' | 'results'

interface SharedTake {
  take: Take
  wav: ArrayBuffer
}

type Msg =
  | { t: 'hello'; name: string; id: string }
  | { t: 'state'; players: PartyPlayer[]; pack: PartyPackRef | null; status: Status; votes: Record<string, string> }
  | { t: 'roles'; roles: string[] }
  | { t: 'progress'; done: number; assigned: number; ready: boolean }
  | { t: 'take'; take: Take; wav: ArrayBuffer }
  | { t: 'premiere'; at: number }
  | { t: 'reaction'; emoji: string; from: string }
  | { t: 'vote'; for: string }
  | { t: 'ping'; c: number }
  | { t: 'pong'; c: number; h: number }
  | { t: 'kick' }
  | { t: 'status'; status: Status }

interface PartyState {
  status: Status
  code: string
  isHost: boolean
  meId: string
  players: PartyPlayer[]
  pack: PartyPackRef | null
  votes: Record<string, string>
  reactions: { id: string; emoji: string; from: string; x: number }[]
  error: string | null
  clockOffset: number
  premiereAt: number | null
}

export const useParty = create<PartyState>(() => ({
  status: 'idle',
  code: '',
  isHost: false,
  meId: '',
  players: [],
  pack: null,
  votes: {},
  reactions: [],
  error: null,
  clockOffset: 0,
  premiereAt: null,
}))

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const newCode = () => Array.from({ length: 6 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('')
const peerId = (code: string) => `dubdub-room-${code.toLowerCase()}`

let peer: Peer | null = null
let hostConn: DataConnection | null = null
const conns = new Map<string, DataConnection>() // host: playerId -> conn
const sharedTakes = new Map<string, SharedTake>() // lineId -> latest shared take
const set = useParty.setState
const get = useParty.getState

function packRef(p: Pack): PartyPackRef {
  return { packId: p.id, title: p.title, lineCount: p.lines.length, characters: p.characters, thumb: p.thumbUrl, source: p.source }
}

// ---------- helpers both sides ----------
function myRoles() {
  return get().players.find((p) => p.id === get().meId)?.roles ?? []
}

export function assignedLines(pack: Pack, roles: string[]) {
  return new Set(pack.lines.filter((l) => l.characters.some((c) => roles.includes(c)) || (!l.characters.length && roles.includes('Other'))).map((l) => l.id))
}

function applyPartyLines() {
  const s = useStore.getState()
  const pk = get().pack
  if (!pk || s.pack?.id !== pk.packId || get().status === 'idle') return s.setPartyLines(null)
  s.setPartyLines(assignedLines(s.pack, myRoles()))
}

async function receiveTake(take: Take, wav: ArrayBuffer) {
  const key = `take/${take.packId}/${take.id}.wav`
  await putFile(key, new Blob([wav], { type: 'audio/wav' }))
  forgetBuffer(key)
  const t: Take = { ...take, blobKey: key }
  await putTake(t)
  const s = useStore.getState()
  if (s.pack?.id === take.packId) {
    useStore.setState({ takes: [...s.takes.filter((x) => x.id !== t.id), t] })
    s.updateLine(t.lineId, { activeTakeId: t.id }, { history: false })
  }
}

let progressTimer: ReturnType<typeof setTimeout> | undefined
function reportProgress() {
  clearTimeout(progressTimer)
  progressTimer = setTimeout(reportProgressNow, 250)
}
function reportProgressNow() {
  const s = useStore.getState()
  const pk = get().pack
  let done = 0
  let assigned = 0
  if (pk && s.pack?.id === pk.packId) {
    const mine = assignedLines(s.pack, myRoles())
    assigned = mine.size
    done = [...mine].filter((id) => s.project?.lines[id]?.activeTakeId).length
  }
  const ready = !!(pk && s.packs.some((p) => p.id === pk.packId))
  if (get().isHost) updatePlayer(get().meId, { done, assigned, ready })
  else send({ t: 'progress', done, assigned, ready })
}

function addReaction(emoji: string, from: string) {
  const r = { id: nanoid(6), emoji, from, x: 10 + Math.random() * 80 }
  set({ reactions: [...get().reactions.slice(-30), r] })
  setTimeout(() => set({ reactions: get().reactions.filter((x) => x.id !== r.id) }), 2600)
}

// ---------- host ----------
function broadcast(m: Msg, except?: string) {
  for (const [id, c] of conns) if (id !== except && c.open) c.send(m)
}
function pushState() {
  const { players, pack, status, votes } = get()
  broadcast({ t: 'state', players, pack, status, votes })
}
function updatePlayer(id: string, patch: Partial<PartyPlayer>) {
  set({ players: get().players.map((p) => (p.id === id ? { ...p, ...patch } : p)) })
  pushState()
}

function hostHandle(conn: DataConnection, m: Msg) {
  const pid = conn.metadata?.id as string
  switch (m.t) {
    case 'hello': {
      conns.set(m.id, conn)
      const exists = get().players.some((p) => p.id === m.id)
      set({ players: exists ? get().players.map((p) => (p.id === m.id ? { ...p, name: m.name } : p)) : [...get().players, { id: m.id, name: m.name, roles: [], done: 0, assigned: 0, host: false, ready: false }] })
      pushState()
      for (const st of sharedTakes.values()) conn.send({ t: 'take', take: st.take, wav: st.wav } satisfies Msg)
      break
    }
    case 'roles': {
      const taken = new Set(get().players.filter((p) => p.id !== pid).flatMap((p) => p.roles))
      updatePlayer(pid, { roles: m.roles.filter((r) => !taken.has(r)) })
      break
    }
    case 'progress':
      updatePlayer(pid, { done: m.done, assigned: m.assigned, ready: m.ready })
      break
    case 'take':
      sharedTakes.set(m.take.lineId, { take: m.take, wav: m.wav })
      broadcast(m, pid)
      receiveTake(m.take, m.wav).then(reportProgress)
      break
    case 'reaction':
      broadcast(m, pid)
      addReaction(m.emoji, m.from)
      break
    case 'vote':
      set({ votes: { ...get().votes, [pid]: m.for } })
      pushState()
      break
    case 'ping':
      conn.send({ t: 'pong', c: m.c, h: Date.now() } satisfies Msg)
      break
  }
}

export async function createRoom(name: string, pack: Pack) {
  await leaveRoom()
  set({ status: 'connecting', error: null })
  const meId = nanoid(8)
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = newCode()
    try {
      peer = await openPeer(peerId(code))
      set({
        code,
        isHost: true,
        meId,
        status: 'lobby',
        pack: packRef(pack),
        votes: {},
        players: [{ id: meId, name, roles: [], done: 0, assigned: 0, host: true, ready: true }],
      })
      peer.on('connection', (conn) => {
        conn.on('data', (d) => hostHandle(conn, d as Msg))
        conn.on('close', () => {
          const id = conn.metadata?.id as string
          conns.delete(id)
          set({ players: get().players.filter((p) => p.id !== id) })
          pushState()
        })
      })
      peer.on('disconnected', () => peer?.reconnect())
      applyPartyLines()
      return code
    } catch (e) {
      if ((e as { type?: string }).type !== 'unavailable-id') {
        set({ status: 'idle', error: humanError(e) })
        throw e
      }
    }
  }
  set({ status: 'idle', error: 'Could not create a room, try again' })
}

/** Optional TURN relay for strict networks: set VITE_ICE_SERVERS to a JSON RTCIceServer[] in Vercel. */
const ICE: RTCIceServer[] | undefined = (() => {
  try {
    const raw = import.meta.env.VITE_ICE_SERVERS as string | undefined
    return raw ? [{ urls: 'stun:stun.l.google.com:19302' }, ...JSON.parse(raw)] : undefined
  } catch {
    return undefined
  }
})()

function openPeer(id?: string): Promise<Peer> {
  return new Promise((res, rej) => {
    const opts = { debug: 1, ...(ICE ? { config: { iceServers: ICE } } : {}) }
    const p = id ? new Peer(id, opts) : new Peer(opts)
    const t = setTimeout(() => rej(new Error('Timed out reaching the matchmaking server')), 15000)
    p.once('open', () => {
      clearTimeout(t)
      res(p)
    })
    p.once('error', (e) => {
      clearTimeout(t)
      p.destroy()
      rej(e)
    })
  })
}

const humanError = (e: unknown) => {
  const t = (e as { type?: string }).type
  if (t === 'peer-unavailable') return 'No room with that code. Check it and try again.'
  if (t === 'network' || t === 'server-error') return 'Can’t reach the matchmaking server. Check your connection.'
  if (t === 'browser-incompatible') return 'This browser doesn’t support WebRTC.'
  return (e as Error).message ?? String(e)
}

// ---------- guest ----------
function send(m: Msg) {
  if (hostConn?.open) hostConn.send(m)
}

export async function joinRoom(code: string, name: string) {
  await leaveRoom()
  code = code.trim().toUpperCase()
  set({ status: 'connecting', error: null, code })
  const meId = (localStorage.getItem('dubdub.pid') as string) || nanoid(8)
  localStorage.setItem('dubdub.pid', meId)
  try {
    peer = await openPeer()
    const conn = peer.connect(peerId(code), { reliable: true, metadata: { id: meId } })
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('No room with that code (or the host went offline).')), 12000)
      conn.once('open', () => {
        clearTimeout(t)
        res()
      })
      peer!.once('error', (e) => {
        clearTimeout(t)
        rej(e)
      })
    })
    hostConn = conn
    set({ isHost: false, meId, status: 'lobby' })
    conn.on('data', (d) => guestHandle(d as Msg))
    conn.on('close', () => {
      if (get().status !== 'idle') set({ status: 'idle', error: 'The host closed the room.' })
      useStore.getState().setPartyLines(null)
    })
    send({ t: 'hello', name, id: meId })
    // clock sync for synchronized premieres
    let best = Infinity
    const onPong = (d: unknown) => {
      const m = d as Msg
      if (m.t !== 'pong') return
      const rtt = Date.now() - m.c
      if (rtt < best) {
        best = rtt
        set({ clockOffset: m.h - (m.c + rtt / 2) })
      }
    }
    conn.on('data', onPong)
    for (let i = 0; i < 6; i++) setTimeout(() => send({ t: 'ping', c: Date.now() }), i * 300)
  } catch (e) {
    set({ status: 'idle', error: humanError(e) })
    peer?.destroy()
    peer = null
  }
}

async function guestHandle(m: Msg) {
  switch (m.t) {
    case 'state': {
      const prevPack = get().pack?.packId
      const prevStatus = get().status
      if (prevStatus !== m.status && (m.status === 'voting' || m.status === 'lobby')) useStore.getState().go('party')
      set({ players: m.players, pack: m.pack, status: m.status, votes: m.votes })
      if (m.pack && m.pack.packId !== prevPack) await ensurePack(m.pack)
      applyPartyLines()
      reportProgress()
      break
    }
    case 'take':
      await receiveTake(m.take, m.wav)
      reportProgress()
      break
    case 'premiere':
      startPremiereAt(m.at - get().clockOffset)
      break
    case 'reaction':
      addReaction(m.emoji, m.from)
      break
    case 'kick':
      await leaveRoom()
      set({ error: 'You were removed from the room.' })
      break
  }
}

/** Guests get the host's pack automatically when it comes from GameBanana. */
export async function ensurePack(ref: PartyPackRef) {
  const s = useStore.getState()
  if (await getPack(ref.packId)) {
    if (s.pack?.id !== ref.packId) await s.openPack(ref.packId, 0, false)
    return true
  }
  if (ref.source.type === 'gamebanana') {
    const src = ref.source
    const pack = await s.importCatalog(
      { source: 'gamebanana', id: String(src.modId), title: ref.title, thumb: ref.thumb, images: [], files: [], url: src.url },
      { id: String(src.fileId), name: ref.title, size: 0, downloadUrl: `https://gamebanana.com/dl/${src.fileId}` },
    )
    if (pack) {
      await s.openPack(pack.id, 0, false)
      reportProgress()
      return true
    }
  }
  return false
}

// ---------- shared actions ----------
export function setMyRoles(roles: string[]) {
  if (get().isHost) {
    const taken = new Set(get().players.filter((p) => p.id !== get().meId).flatMap((p) => p.roles))
    updatePlayer(get().meId, { roles: roles.filter((r) => !taken.has(r)) })
  } else {
    send({ t: 'roles', roles })
    set({ players: get().players.map((p) => (p.id === get().meId ? { ...p, roles } : p)) })
  }
  applyPartyLines()
  setTimeout(reportProgress, 50)
}

export function hostSetStatus(status: Status) {
  if (!get().isHost) return
  set({ status, ...(status === 'voting' ? { votes: {} } : {}) })
  pushState()
  if (status === 'voting' || status === 'lobby') useStore.getState().go('party')
  applyPartyLines()
}

export function hostChangePack(p: Pack) {
  if (!get().isHost) return
  sharedTakes.clear()
  set({ pack: packRef(p), players: get().players.map((x) => ({ ...x, roles: [], done: 0 })) })
  pushState()
  applyPartyLines()
}

export function kick(id: string) {
  const c = conns.get(id)
  c?.send({ t: 'kick' } satisfies Msg)
  setTimeout(() => c?.close(), 200)
}

export function react(emoji: string) {
  const me = get().players.find((p) => p.id === get().meId)?.name ?? '?'
  addReaction(emoji, me)
  const m: Msg = { t: 'reaction', emoji, from: me }
  if (get().isHost) broadcast(m)
  else send(m)
}

export function vote(forId: string) {
  if (get().isHost) {
    set({ votes: { ...get().votes, [get().meId]: forId } })
    pushState()
  } else {
    send({ t: 'vote', for: forId })
    set({ votes: { ...get().votes, [get().meId]: forId } })
  }
}

export function hostPremiere() {
  if (!get().isHost) return
  const at = Date.now() + 2500
  set({ status: 'premiere' })
  pushState()
  broadcast({ t: 'premiere', at })
  startPremiereAt(at)
}

function startPremiereAt(localAt: number) {
  set({ premiereAt: localAt, status: 'premiere' })
  const s = useStore.getState()
  setTimeout(async () => {
    const st = useStore.getState()
    if (!st.pack) return
    await engine.play(st.pack, st.project, st.takes, { from: 0, useTakes: true })
    if (get().isHost && get().status === 'premiere') hostSetStatus('voting')
  }, Math.max(0, localAt - Date.now()))
  void s
}

export async function leaveRoom() {
  engine.stop()
  for (const c of conns.values()) c.close()
  conns.clear()
  hostConn?.close()
  hostConn = null
  peer?.destroy()
  peer = null
  sharedTakes.clear()
  set({ status: 'idle', code: '', isHost: false, players: [], pack: null, votes: {}, premiereAt: null })
  useStore.getState().setPartyLines(null)
}

// Share every take recorded during a party.
window.addEventListener('dubdub:take', async (e) => {
  const take = (e as CustomEvent<Take>).detail
  const { status, pack } = get()
  if (status === 'idle' || !pack || take.packId !== pack.packId) return
  const blob = await getFile(take.blobKey)
  if (!blob) return
  const wav = await blob.arrayBuffer()
  const me = get().players.find((p) => p.id === get().meId)?.name
  const t: Take = { ...take, player: me }
  if (get().isHost) {
    sharedTakes.set(take.lineId, { take: t, wav })
    broadcast({ t: 'take', take: t, wav })
  } else send({ t: 'take', take: t, wav })
  setTimeout(reportProgress, 100)
})

// Keep progress fresh when the user changes active takes manually.
useStore.subscribe((s, prev) => {
  if (get().status === 'idle') return
  if (s.project !== prev.project || s.packs !== prev.packs) reportProgress()
  if (s.pack?.id !== prev.pack?.id) applyPartyLines()
})
