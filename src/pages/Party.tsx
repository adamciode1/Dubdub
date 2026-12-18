import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { Users, Copy, Crown, Mic, Play, LogOut, Check, Loader2, Trophy, UserX, Film, Clapperboard, Upload, Flag, Download } from 'lucide-react'
import { useStore } from '../store'
import { useParty, createRoom, joinRoom, leaveRoom, setMyRoles, hostSetStatus, hostPremiere, hostChangePack, react, vote, kick, assignedLines, setFinished } from '../lib/party'
import ExportPanel from '../components/ExportPanel'
import { engine } from '../lib/engine'
import { useBlobUrl, useEngine } from '../lib/hooks'
import { Button, Progress } from '../components/ui'
import { charColor } from '../lib/util'

const EMOJIS = ['😂', '🔥', '💀', '👏', '😭', '🤯', '❤️', '🍿']

function NameField() {
  const name = useStore((s) => s.settings.playerName)
  const set = useStore((s) => s.setSettings)
  return (
    <label className="block">
      <span className="text-sm text-ink-300">Your name</span>
      <input value={name} onChange={(e) => set({ playerName: e.target.value.slice(0, 24) })} placeholder="e.g. Shrek Enjoyer" className="mt-1 h-11 w-full rounded-xl border border-ink-600 bg-ink-800 px-3 outline-none focus:border-amber" />
    </label>
  )
}

function Start() {
  const packs = useStore((s) => s.packs)
  const current = useStore((s) => s.pack)
  const name = useStore((s) => s.settings.playerName)
  const go = useStore((s) => s.go)
  const err = useParty((s) => s.error)
  const status = useParty((s) => s.status)
  const [packId, setPackId] = useState(current?.id ?? packs[0]?.id ?? '')
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.split('?')[1] ?? '').get('join') ?? '')
  const busy = status === 'connecting'

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">Dub together</h1>
      <p className="mt-1 text-ink-300">Split the characters with friends. Everyone records on their own device, then you watch the premiere together, in sync, and vote for the best voice.</p>
      {err && <p className="mt-4 rounded-xl border border-rec/40 bg-rec/10 p-3 text-sm text-rec">{err}</p>}
      <div className="mt-6 max-w-sm">
        <NameField />
      </div>
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <div className="panel p-5">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Crown size={18} className="text-amber" /> Host a room
          </h2>
          <p className="mt-1 text-sm text-ink-400">Pick a pack from your library. Friends get it automatically if it came from GameBanana.</p>
          {packs.length ? (
            <select value={packId} onChange={(e) => setPackId(e.target.value)} className="mt-4 h-11 w-full rounded-xl border border-ink-600 bg-ink-800 px-3">
              {packs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} ({p.lines.length} lines)
                </option>
              ))}
            </select>
          ) : (
            <Button className="mt-4 w-full" variant="outline" onClick={() => go('browse')}>
              Import a pack first
            </Button>
          )}
          <Button
            className="mt-3 w-full"
            variant="primary"
            disabled={!packId || !name.trim() || busy}
            onClick={async () => {
              const s = useStore.getState()
              if (s.pack?.id !== packId) await s.openPack(packId, 0, false)
              const p = useStore.getState().pack
              if (p) await createRoom(name.trim(), p)
            }}
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Users size={16} />} Create room
          </Button>
        </div>
        <div className="panel p-5">
          <h2 className="text-lg font-bold">Join a room</h2>
          <p className="mt-1 text-sm text-ink-400">Enter the 6-letter code from your host.</p>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
            placeholder="ABC234"
            className="tc mt-4 h-11 w-full rounded-xl border border-ink-600 bg-ink-800 px-3 text-center text-2xl tracking-[0.4em] outline-none focus:border-amber"
          />
          <Button className="mt-3 w-full" variant="primary" disabled={code.length !== 6 || !name.trim() || busy} onClick={() => joinRoom(code, name.trim())}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Users size={16} />} Join
          </Button>
        </div>
      </div>
      <p className="mt-6 text-xs text-ink-500">
        Rooms are peer-to-peer (WebRTC). Takes go straight from device to device and are never stored on a server. Packs stay on each player’s device.
      </p>
    </div>
  )
}

export function Premiere() {
  const pack = useStore((s) => s.pack)
  const videoUrl = useBlobUrl(pack?.videoKey)
  const reactions = useParty((s) => s.reactions)
  const at = useParty((s) => s.premiereAt)
  const vRef = useRef<HTMLVideoElement>(null)
  useEngine()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(i)
  }, [])
  useEffect(() => {
    const prev = engine.video
    engine.attachVideo(vRef.current)
    return () => engine.attachVideo(prev)
  }, [videoUrl])
  const t = engine.time
  const cur = pack?.lines.find((l) => t >= l.start && t < l.start + l.duration)
  const countdown = at && at > now ? Math.ceil((at - now) / 1000) : 0
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-black">
      <div className="relative min-h-0 flex-1">
        {videoUrl && <video ref={vRef} src={videoUrl} muted playsInline className="absolute inset-0 h-full w-full object-contain" />}
        {cur && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-6 pt-16 text-center">
            <p className="text-xs font-bold tracking-widest uppercase" style={{ color: charColor(cur.characters[0]) }}>
              {cur.characters.join(' & ')}
            </p>
            <p className="text-2xl font-semibold">{cur.caption}</p>
          </div>
        )}
        {countdown > 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70">
            <p className="text-sm tracking-[0.3em] text-ink-300 uppercase">World premiere in</p>
            <p className="text-9xl font-extrabold text-amber">{countdown}</p>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {reactions.map((r) => (
            <div key={r.id} className="absolute bottom-10 animate-[floatup_2.6s_ease-out_forwards] text-center" style={{ left: `${r.x}%` }}>
              <div className="text-5xl">{r.emoji}</div>
              <div className="text-[10px] text-white/70">{r.from}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="flex justify-center gap-2 bg-ink-950 p-3">
        {EMOJIS.map((e) => (
          <button key={e} onClick={() => react(e)} className="rounded-xl bg-ink-800 px-3 py-2 text-2xl transition hover:scale-110 hover:bg-ink-700">
            {e}
          </button>
        ))}
      </div>
      <style>{`@keyframes floatup{0%{transform:translateY(0) scale(.6);opacity:0}15%{opacity:1;transform:translateY(-40px) scale(1.1)}100%{transform:translateY(-60vh) scale(1);opacity:0}}`}</style>
    </div>
  )
}

export default function Party() {
  const st = useParty()
  const pack = useStore((s) => s.pack)
  const packs = useStore((s) => s.packs)
  const go = useStore((s) => s.go)
  const importZip = useStore((s) => s.importZip)
  const notify = useStore((s) => s.notify)
  const [qr, setQr] = useState('')
  const link = `${location.origin}/#/party?join=${st.code}`
  const me = st.players.find((p) => p.id === st.meId)
  const haveP = !!st.pack && packs.some((p) => p.id === st.pack!.packId)
  const zipRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (st.code) QRCode.toDataURL(link, { margin: 1, width: 220, color: { dark: '#0b0c10', light: '#ffffff' } }).then(setQr)
  }, [st.code, link])

  const takenBy = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of st.players) for (const r of p.roles) m.set(r, p.name)
    return m
  }, [st.players])

  if (st.status === 'idle' || st.status === 'connecting') return <Start />

  const chars = st.pack?.characters.length ? st.pack.characters : ['Other']
  const unassigned = chars.filter((c) => !takenBy.has(c))
  const totalAssigned = st.players.reduce((a, p) => a + p.assigned, 0)
  const totalDone = st.players.reduce((a, p) => a + p.done, 0)
  const myLines = pack && me ? assignedLines(pack, me.id, st.players) : new Set<string>()
  const finishedCount = st.players.filter((p) => p.finished).length
  const waitingFor = st.players.filter((p) => !p.finished).map((p) => (p.id === st.meId ? 'you' : p.name))

  const tally = Object.values(st.votes).reduce<Record<string, number>>((a, v) => ((a[v] = (a[v] ?? 0) + 1), a), {})
  const winner = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex-1">
          <p className="text-xs tracking-widest text-ink-400 uppercase">{st.isHost ? 'You are hosting' : 'You joined'} · room</p>
          <h1 className="tc text-5xl font-bold tracking-[0.2em] text-amber">{st.code}</h1>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                navigator.clipboard.writeText(link)
                notify('Invite link copied', 'ok')
              }}
            >
              <Copy size={14} /> Copy invite link
            </Button>
            <Button size="sm" variant="ghost" onClick={() => leaveRoom()}>
              <LogOut size={14} /> Leave
            </Button>
          </div>
        </div>
        {qr && <img src={qr} alt="Join QR" className="h-28 w-28 rounded-xl" />}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="flex flex-col gap-4">
          <div className="panel p-4">
            <p className="text-xs tracking-widest text-ink-400 uppercase">Scene</p>
            <div className="mt-2 flex items-center gap-3">
              {st.pack?.thumb && <img src={st.pack.thumb} className="h-14 w-24 rounded-lg object-cover" alt="" />}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{st.pack?.title}</p>
                <p className="text-xs text-ink-400">
                  {st.pack?.lineCount} lines · {chars.length} characters
                </p>
              </div>
              {st.isHost && st.status === 'lobby' && packs.length > 1 && (
                <select
                  className="h-9 max-w-40 rounded-lg border border-ink-600 bg-ink-800 px-2 text-sm"
                  value={st.pack?.packId}
                  onChange={async (e) => {
                    await useStore.getState().openPack(e.target.value, 0, false)
                    const p = useStore.getState().pack
                    if (p) hostChangePack(p)
                  }}
                >
                  {packs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {!haveP && (
              <div className="mt-3 rounded-xl border border-amber/40 bg-amber/10 p-3 text-sm">
                {st.pack?.source.type === 'gamebanana' ? (
                  <p className="flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Getting the pack from GameBanana…
                  </p>
                ) : (
                  <>
                    <p>The host imported this pack from a ZIP. Import the same ZIP file to join in.</p>
                    <Button size="sm" className="mt-2" onClick={() => zipRef.current?.click()}>
                      <Upload size={14} /> Choose ZIP
                    </Button>
                    <input
                      ref={zipRef}
                      type="file"
                      accept=".zip,.rar,.7z"
                      hidden
                      onChange={async (e) => {
                        const f = e.target.files?.[0]
                        if (!f) return
                        const p = await importZip(f)
                        if (p && p.id !== st.pack?.packId) notify('That ZIP is different from the host’s pack', 'error')
                        else if (p) {
                          await useStore.getState().openPack(p.id, 0, false)
                        }
                      }}
                    />
                  </>
                )}
              </div>
            )}
          </div>

          <div className="panel p-4">
            <p className="text-xs tracking-widest text-ink-400 uppercase">Pick your characters</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {chars.map((c) => {
                const mine = me?.roles.includes(c)
                const owner = takenBy.get(c)
                const locked = !!owner && !mine
                return (
                  <button
                    key={c}
                    disabled={locked || st.status === 'results'}
                    onClick={() => setMyRoles(mine ? me!.roles.filter((r) => r !== c) : [...(me?.roles ?? []), c])}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${mine ? 'border-amber bg-amber/10' : locked ? 'border-ink-700 opacity-50' : 'border-ink-600 hover:border-ink-400'}`}
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: charColor(c) }} />
                    {c}
                    {owner && <span className="text-xs text-ink-400">· {mine ? 'you' : owner}</span>}
                    {mine && <Check size={14} className="text-amber" />}
                  </button>
                )
              })}
            </div>
            {unassigned.length > 0 && <p className="mt-3 text-xs text-ink-500">Unclaimed characters keep their original voice.</p>}
          </div>

          {st.status === 'lobby' && (
            <div className="panel flex flex-wrap items-center gap-3 p-4">
              {st.isHost ? (
                <>
                  <p className="flex-1 text-sm text-ink-300">When everyone has picked characters, start the recording session.</p>
                  <Button variant="primary" onClick={() => hostSetStatus('recording')} disabled={!st.players.some((p) => p.roles.length)}>
                    <Mic size={16} /> Start recording
                  </Button>
                </>
              ) : (
                <p className="text-sm text-ink-300">Waiting for the host to start the session…</p>
              )}
            </div>
          )}

          {st.status === 'recording' && (
            <div className="panel p-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex-1">
                  <p className="font-semibold">Recording session</p>
                  <p className="text-sm text-ink-400">
                    You have {myLines.size} line{myLines.size === 1 ? '' : 's'}. Record them in the Studio. Each take is shared with the room as soon as you finish it.
                  </p>
                </div>
                <Button variant="rec" disabled={!haveP || !myLines.size} onClick={() => go('studio')}>
                  <Clapperboard size={16} /> Open studio
                </Button>
              </div>
              <Progress value={totalAssigned ? totalDone / totalAssigned : 0} tone="take" className="mt-4" />
              <p className="tc mt-1 text-xs text-ink-400">
                {totalDone}/{totalAssigned} lines recorded by the room
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-ink-700 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">
                    {finishedCount}/{st.players.length} finished
                  </p>
                  <p className="truncate text-xs text-ink-400">
                    {waitingFor.length ? `Waiting for ${waitingFor.join(', ')}. The premiere starts by itself when everyone is finished.` : 'Everyone is finished. Starting the premiere…'}
                  </p>
                </div>
                <Button variant={me?.finished ? 'soft' : 'primary'} onClick={() => setFinished(!me?.finished)} data-testid="finish-btn">
                  {me?.finished ? (
                    <>
                      <Check size={16} /> Finished (undo)
                    </>
                  ) : (
                    <>
                      <Flag size={16} /> I'm finished
                    </>
                  )}
                </Button>
              </div>
              {me && !me.finished && me.done < me.assigned && (
                <p className="mt-2 text-xs text-ink-500">
                  {me.assigned - me.done} of your lines have no take yet. They’ll play the original voice.
                </p>
              )}
              {st.isHost && (
                <Button className="mt-4 w-full" variant="primary" onClick={hostPremiere} disabled={!totalDone}>
                  <Film size={16} /> {totalDone < totalAssigned ? 'Premiere now (some lines unrecorded)' : 'Premiere the dub!'}
                </Button>
              )}
            </div>
          )}

          {(st.status === 'voting' || st.status === 'results') && (
            <div className="panel p-5">
              <h2 className="flex items-center gap-2 text-xl font-bold">
                <Trophy size={20} className="text-amber" /> {st.status === 'voting' ? 'Vote: best voice' : 'Best voice'}
              </h2>
              {st.status === 'voting' ? (
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {st.players
                    .filter((p) => p.roles.length && p.id !== st.meId)
                    .map((p) => (
                      <button key={p.id} onClick={() => vote(p.id)} className={`rounded-xl border p-3 text-left transition ${st.votes[st.meId] === p.id ? 'border-amber bg-amber/10' : 'border-ink-600 hover:border-ink-400'}`}>
                        <p className="font-semibold">{p.name}</p>
                        <p className="text-xs text-ink-400">{p.roles.join(', ')}</p>
                      </button>
                    ))}
                </div>
              ) : winner ? (
                <p className="mt-3 text-3xl font-extrabold">
                  🏆 {st.players.find((p) => p.id === winner[0])?.name ?? 'Someone'} <span className="text-base font-normal text-ink-400">with {winner[1]} vote{winner[1] > 1 ? 's' : ''}</span>
                </p>
              ) : (
                <p className="mt-3 text-ink-400">No votes were cast.</p>
              )}
              <p className="mt-3 text-xs text-ink-400">{Object.keys(st.votes).length} vote(s) in</p>
              <div className="mt-5 border-t border-ink-700 pt-4">
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  <Download size={15} className="text-amber" /> Download the dub
                </p>
                {haveP && pack?.id === st.pack?.packId ? <ExportPanel compact /> : <p className="text-xs text-ink-400">Get the pack first to export.</p>}
                <p className="mt-2 text-[11px] text-ink-500">Everything renders on this device with every player’s takes. Nothing is uploaded.</p>
              </div>
              {st.isHost && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {st.status === 'voting' && (
                    <Button variant="primary" onClick={() => hostSetStatus('results')}>
                      Reveal winner
                    </Button>
                  )}
                  <Button onClick={hostPremiere}>
                    <Play size={15} /> Watch again
                  </Button>
                  <Button variant="outline" onClick={() => hostSetStatus('lobby')}>
                    New round
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="panel h-fit p-4">
          <p className="mb-3 text-xs tracking-widest text-ink-400 uppercase">Players · {st.players.length}</p>
          <div className="flex flex-col gap-2">
            {st.players.map((p) => (
              <div key={p.id} className="flex items-center gap-3 rounded-xl bg-ink-800 p-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-ink-600 font-bold">{p.name.slice(0, 1).toUpperCase()}</div>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 truncate text-sm font-semibold">
                    {p.name} {p.host && <Crown size={12} className="text-amber" />} {p.id === st.meId && <span className="text-xs font-normal text-ink-400">(you)</span>}
                  </p>
                  <p className="truncate text-xs text-ink-400">{p.roles.join(', ') || 'no characters yet'}</p>
                  {st.status === 'recording' && p.finished && <p className="text-[11px] font-semibold text-take">✓ finished</p>}
                  {st.status === 'recording' && p.assigned > 0 && <Progress value={p.done / p.assigned} tone="take" className="mt-1" />}
                </div>
                {!p.ready && <Loader2 size={14} className="animate-spin text-ink-400" />}
                {st.isHost && !p.host && (
                  <button onClick={() => kick(p.id)} className="text-ink-500 hover:text-rec" title="Remove player">
                    <UserX size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
