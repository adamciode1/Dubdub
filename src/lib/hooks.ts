import { useEffect, useState, useSyncExternalStore } from 'react'
import { getFile } from './db'
import { engine } from './engine'
import { bufferFor } from './audio'

export function useBlobUrl(key: string | null | undefined) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!key) {
      setUrl(null)
      return
    }
    let u: string | null = null
    let alive = true
    getFile(key).then((b) => {
      if (!alive || !b) return
      u = URL.createObjectURL(b)
      setUrl(u)
    })
    return () => {
      alive = false
      if (u) URL.revokeObjectURL(u)
    }
  }, [key])
  return url
}

export function useBuffer(key: string | null | undefined) {
  const [buf, setBuf] = useState<AudioBuffer | null>(null)
  useEffect(() => {
    if (!key) {
      setBuf(null)
      return
    }
    let alive = true
    bufferFor(key)
      .then((b) => alive && setBuf(b))
      .catch(() => alive && setBuf(null))
    return () => {
      alive = false
    }
  }, [key])
  return buf
}

/** Re-render on transport changes (throttled ~30fps by the engine). */
export function useEngine() {
  return useSyncExternalStore(
    (l) => engine.subscribe(l),
    () => engine.version,
  )
}

export function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

export function useElementWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [ref])
  return w
}

/** Coarse transport state (playing / recording / phase): re-renders only when that changes. */
export function useEngineStatus() {
  return useSyncExternalStore(
    (l) => engine.subscribe(l),
    () => `${engine.playing ? 1 : 0}${engine.recording ? 1 : 0}${engine.phase}`,
  )
}
