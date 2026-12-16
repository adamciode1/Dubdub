import { openDB, type IDBPDatabase } from 'idb'
import type { Pack, Project, Take } from './types'

let dbp: Promise<IDBPDatabase> | null = null

function db() {
  if (!dbp) {
    dbp = openDB('dubdub', 1, {
      upgrade(d) {
        d.createObjectStore('packs', { keyPath: 'id' })
        d.createObjectStore('files') // key -> Blob
        const t = d.createObjectStore('takes', { keyPath: 'id' })
        t.createIndex('byPack', 'packId')
        d.createObjectStore('projects', { keyPath: 'packId' })
        d.createObjectStore('kv')
      },
    })
    // ask the browser not to evict our data under storage pressure
    navigator.storage?.persist?.().catch(() => {})
  }
  return dbp
}

export const putFile = async (key: string, blob: Blob) => (await db()).put('files', blob, key)
export const getFile = async (key: string): Promise<Blob | undefined> => (await db()).get('files', key)
export const delFile = async (key: string) => (await db()).delete('files', key)

export const putPack = async (p: Pack) => (await db()).put('packs', p)
export const getPack = async (id: string): Promise<Pack | undefined> => (await db()).get('packs', id)
export const listPacks = async (): Promise<Pack[]> =>
  ((await (await db()).getAll('packs')) as Pack[]).sort((a, b) => b.importedAt - a.importedAt)

export async function deletePack(id: string) {
  const d = await db()
  const p: Pack | undefined = await d.get('packs', id)
  if (!p) return
  const keys = [p.iconKey, p.videoKey, p.backingKey, ...p.lines.flatMap((l) => [l.audioKey, l.imageKey])]
  for (const k of new Set(keys)) if (k) await d.delete('files', k)
  for (const t of await listTakes(id)) await deleteTake(t)
  await d.delete('projects', id)
  await d.delete('packs', id)
}

export const putTake = async (t: Take) => (await db()).put('takes', t)
export const listTakes = async (packId: string): Promise<Take[]> =>
  ((await (await db()).getAllFromIndex('takes', 'byPack', packId)) as Take[]).sort((a, b) => a.createdAt - b.createdAt)
export async function deleteTake(t: Take) {
  const d = await db()
  await d.delete('files', t.blobKey)
  await d.delete('takes', t.id)
}

export const putProject = async (p: Project) => (await db()).put('projects', { ...p, updatedAt: Date.now() })
export const getProject = async (id: string): Promise<Project | undefined> => (await db()).get('projects', id)

export const kvGet = async <T,>(k: string): Promise<T | undefined> => (await db()).get('kv', k)
export const kvSet = async (k: string, v: unknown) => (await db()).put('kv', v, k)

export async function storageEstimate() {
  try {
    const e = await navigator.storage.estimate()
    return { used: e.usage ?? 0, quota: e.quota ?? 0 }
  } catch {
    return { used: 0, quota: 0 }
  }
}
