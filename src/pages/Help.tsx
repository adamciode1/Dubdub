import { Kbd } from '../components/ui'
import { useStore } from '../store'

const Q = ({ q, children }: { q: string; children: React.ReactNode }) => (
  <details className="panel group p-4 open:pb-5">
    <summary className="cursor-pointer list-none font-semibold marker:hidden">
      <span className="mr-2 inline-block text-amber transition group-open:rotate-90">›</span>
      {q}
    </summary>
    <div className="mt-2 pl-5 text-sm leading-relaxed text-ink-300">{children}</div>
  </details>
)

export default function Help() {
  const go = useStore((s) => s.go)
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">How DubDub works</h1>
      <ol className="mt-6 flex flex-col gap-3">
        {[
          ['Pick a scene', <>Open <button className="text-amber underline" onClick={() => go('browse')}>Browse packs</button> and hit Import. The pack streams straight into your browser. No downloads folder, no unzipping.</>],
          ['Hear it', <>Select a line and press <Kbd>H</Kbd> to hear how the original actor delivers it.</>],
          ['Record', <>Press <Kbd>R</Kbd>. The scene pre-rolls, three beeps count you in, and you perform on the silent fourth beat, like a real ADR stage. Retake as often as you like.</>],
          ['Sync it', <>Your take is drawn over the original. Drag it to slip it, nudge with <Kbd>,</Kbd> <Kbd>.</Kbd>, or hit Auto-align. Open the Pro timeline for trims, fades, FX and volume keyframes.</>],
          ['Watch & export', <>Press <Kbd>W</Kbd> to watch the whole dub, then export a free, watermark-free MP4.</>],
        ].map(([t, d], i) => (
          <li key={i} className="panel flex gap-4 p-4">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber font-bold text-ink-950">{i + 1}</span>
            <div>
              <p className="font-semibold">{t}</p>
              <p className="text-sm text-ink-300">{d}</p>
            </div>
          </li>
        ))}
      </ol>

      <h2 className="mt-10 mb-3 text-xl font-bold">Troubleshooting</h2>
      <div className="flex flex-col gap-2">
        <Q q="The browser never asked for microphone permission">
          Permission is requested the first time you press Record (or Enable microphone). If nothing appears, the site is blocked in your browser’s site settings: click the lock/tune icon in the address bar, allow Microphone, and reload. The page must be on HTTPS.
        </Q>
        <Q q="My takes always land late (or early)">
          Every audio device adds some delay. Open <b>Mic &amp; record → Latency compensation</b> and raise it until your takes line up. Bluetooth headphones typically need +150 to +250 ms. Wired headphones need roughly 0 to 40.
        </Q>
        <Q q="I hear the scene, the original voice or other players in my take">
          Speakers play the scene into your mic. DubDub fights this three ways, all on by default in <b>Mic &amp; record</b>: <b>Quiet the scene while I speak</b> mutes the other voices and lowers the music during your line;{' '}
          <b>Remove scene bleed</b> learns the speaker-to-mic echo during the pre-roll (stay silent until the beeps finish) and subtracts it; <b>Clean up takes</b> lowers what’s left between your words. Headphones still give the cleanest result. Keep the
          guide-in-ear option off on speakers.
        </Q>
        <Q q="The original actor talks over my take">
          Some packs ship a background track that still contains the dialogue. DubDub detects this and cancels the original line out of the background, both in preview and in exports. Lowering <b>Pro timeline → Duck music under voices</b> helps with
          whatever remains.
        </Q>
        <Q q="How does a party end?">
          In the recording session everyone presses <b>I’m finished</b> (also in the Studio header). When the last player does, the premiere starts on every device at the same moment. Afterwards you can vote and download the dub (MP4, WAV, every voice
          separately) right from the room. Lines nobody recorded play the original voice.
        </Q>
        <Q q="Importing a pack is slow">
          Most packs ship their video as Theora (.ogv), which Chrome and Safari can’t play. DubDub converts it once to MP4 on import so scrubbing and exporting are instant afterwards. The first import also downloads the media engine (~30 MB, cached afterwards).
        </Q>
        <Q q="My packs disappeared">
          Packs and takes live in your browser’s storage. Private/incognito windows and “clear site data” remove them. Use <b>Watch dub → Back up session</b> to keep your takes safe.
        </Q>
        <Q q="Multiplayer can’t connect">
          Rooms are peer-to-peer (WebRTC). Some strict corporate or school networks block that. Try a home network or mobile hotspot. Everyone needs the same pack: GameBanana packs are fetched automatically, while ZIP packs must be imported on each device.
        </Q>
        <Q q="Does it work on phones?">
          Yes in modern mobile browsers, but recording is more reliable on desktop. Keep the screen on and the tab in front while recording or exporting.
        </Q>
      </div>

      <h2 className="mt-10 mb-3 text-xl font-bold">Credits &amp; rights</h2>
      <p className="text-sm leading-relaxed text-ink-300">
        Dub packs are made by the community and hosted on{' '}
        <a className="text-amber underline" href="https://gamebanana.com/mods/cats/44064" target="_blank" rel="noreferrer">
          GameBanana
        </a>
        ; the pack format comes from{' '}
        <a className="text-amber underline" href="https://yeahmaybe.itch.io/the-choicer-voicer" target="_blank" rel="noreferrer">
          The Choicer Voicer
        </a>{' '}
        by YeahMaybe. DubDub isn’t affiliated with either. Packs often contain copyrighted clips: dubbing them privately is one thing, but check you have the rights before publishing an export.
      </p>
    </div>
  )
}
