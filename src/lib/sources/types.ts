export interface CatalogItem {
  source: string
  id: string
  title: string
  thumb?: string
  author?: string
  category?: string
  addedAt?: number
  views?: number
  likes?: number
  downloads?: number
  nsfw?: boolean
  url?: string
  lang?: string
  /** For mirrors: where the real files live. */
  resolveTo?: { source: string; id: string }
}

export interface CatalogFile {
  id: string
  name: string
  size: number
  downloadUrl: string
  clean?: boolean
  downloads?: number
}

export interface CatalogDetail extends CatalogItem {
  description?: string
  html?: string
  images: string[]
  files: CatalogFile[]
}

export interface CatalogQuery {
  query?: string
  category?: string
  sort?: string
  page?: number
  perPage?: number
}

export interface CatalogPage {
  items: CatalogItem[]
  total: number
  hasMore: boolean
}

export interface PackSourceAdapter {
  id: string
  name: string
  homepage: string
  sorts: { id: string; label: string }[]
  categories(): Promise<{ id: string; name: string; count: number }[]>
  search(q: CatalogQuery, signal?: AbortSignal): Promise<CatalogPage>
  detail(id: string, signal?: AbortSignal): Promise<CatalogDetail>
}
