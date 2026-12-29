import { and, asc, desc, eq, getTableColumns, gte, ilike, inArray, lte, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { Db } from './db/client'
import { CATEGORIES, LISTING_TYPES, leads, listings, users, type Category, type Listing, type ListingType } from './db/schema'

/** [alt, üst] sınır; null = sınırsız. */
type Range = readonly [number | null, number | null]

// Aralıklı filtrelerin anahtarları. Frontend'deki seçenekler (src/lib/filters.ts) bunlarla aynı olmalı.
const AGE_RANGES: Record<string, Range> = { '0': [0, 0], '1-5': [1, 5], '6-10': [6, 10], '11-20': [11, 20], '21+': [21, null] }
const FLOOR_RANGES: Record<string, Range> = { zemin: [null, 0], '1-5': [1, 5], '6-10': [6, 10], '11+': [11, null] }
const BATH_RANGES: Record<string, Range> = { '1': [1, 1], '2': [2, 2], '3': [3, 3], '4+': [4, null] }
const SORTS = ['price_asc', 'price_desc', 'newest', 'area_desc'] as const
type Sort = (typeof SORTS)[number]

export type ListingFilter = {
  type?: ListingType
  category?: Category
  city?: string
  district?: string
  minPrice?: number
  maxPrice?: number
  minArea?: number
  maxArea?: number
  rooms?: string[]
  heating?: string[]
  age?: Range[]
  floor?: Range[]
  baths?: Range[]
  balcony?: boolean
  elevator?: boolean
  parking?: boolean
  furnished?: boolean
  inSite?: boolean
  credit?: boolean
  /** Son kaç gün içinde eklenenler. */
  days?: number
  q?: string
  featured?: boolean
  sort?: Sort
  limit: number
}

type Query = Record<string, string | undefined>

const int = (v: string | undefined) => {
  if (!v) return undefined
  const n = Number(v)
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined
}
const csv = (v: string | undefined) => {
  const items = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30)
  return items.length ? items : undefined
}
const ranges = (v: string | undefined, table: Record<string, Range>) => {
  const r = csv(v)?.map((k) => table[k]).filter((x): x is Range => !!x)
  return r?.length ? r : undefined
}
const yesNo = (v: string | undefined) => (v === '1' ? true : v === '0' ? false : undefined)

export function parseFilter(q: Query): ListingFilter {
  return {
    type: LISTING_TYPES.find((t) => t === q.type),
    category: CATEGORIES.find((c) => c === q.category),
    city: q.city || undefined,
    district: q.district || undefined,
    minPrice: int(q.minPrice),
    maxPrice: int(q.maxPrice),
    minArea: int(q.minArea),
    maxArea: int(q.maxArea),
    rooms: csv(q.rooms),
    heating: csv(q.heating),
    age: ranges(q.age, AGE_RANGES),
    floor: ranges(q.floor, FLOOR_RANGES),
    baths: ranges(q.baths, BATH_RANGES),
    balcony: yesNo(q.balcony),
    elevator: yesNo(q.elevator),
    parking: yesNo(q.parking),
    furnished: yesNo(q.furnished),
    inSite: yesNo(q.inSite),
    credit: yesNo(q.credit),
    days: int(q.days),
    q: q.q?.trim().slice(0, 80) || undefined,
    featured: q.featured === '1' ? true : undefined,
    sort: SORTS.find((s) => s === q.sort),
    limit: Math.min(int(q.limit) || 24, 60),
  }
}

type SimilarTo = Pick<Listing, 'id' | 'category' | 'city' | 'listingType'>

const since = (days: number) => new Date(Date.now() - days * 86_400_000)

// Yalnızca panelde görünen alanlar siteye hiç gönderilmez. Şemaya gizli alan eklendiğinde buraya da eklenmeli.
const PRIVATE_COLUMNS = [
  'address', 'internalNote', 'ownerId', 'contractStart', 'contractEnd', 'contractExclusive', 'contractDoc', 'deedBlock', 'deedParcel', 'deedUnit',
  'propertyNo', 'deedStatus', 'eidsVerified', 'eidsDate', 'minPrice', 'commissionRate', 'keyHolder', 'tenantOccupied', 'showingNote', 'optionUntil',
  'closePrice', 'closeDate', 'closeBuyer', 'closeCommission', 'closeDoc', 'closeSecurePayment',
] as const satisfies readonly (keyof Listing)[]
const publicColumns = Object.fromEntries(
  Object.entries(getTableColumns(listings)).filter(([k]) => !(PRIVATE_COLUMNS as readonly string[]).includes(k)),
) as Omit<ReturnType<typeof getTableColumns<typeof listings>>, (typeof PRIVATE_COLUMNS)[number]>
const publicAgent = { id: users.id, slug: users.slug, name: users.name, title: users.title, phone: users.phone, photo: users.photo }

/** Sitede görünenler: yayında ve opsiyonlu; satılan/kiralanan 30 gün rozetle kalır. */
const visible = () =>
  or(
    inArray(listings.status, ['yayinda', 'opsiyonlu']),
    and(inArray(listings.status, ['satildi', 'kiralandi']), gte(listings.closedAt, since(30))),
  )

export function listingRepo(db: Db) {
  const t = listings
  /** Seçeneği olmayan filtreler (fiyat, m², tarih, kelime). */
  const baseWhere = (f: ListingFilter) => {
    const like = f.q && `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    return [
      visible(),
      f.minPrice !== undefined ? gte(t.price, f.minPrice) : undefined,
      f.maxPrice !== undefined ? lte(t.price, f.maxPrice) : undefined,
      f.minArea !== undefined ? gte(t.areaM2, f.minArea) : undefined,
      f.maxArea !== undefined ? lte(t.areaM2, f.maxArea) : undefined,
      f.days ? gte(t.createdAt, since(f.days)) : undefined,
      like ? or(ilike(t.title, like), ilike(t.description, like)) : undefined,
    ]
  }
  return {
    async list(f: ListingFilter) {
      const inRanges = (col: AnyColumn, rs: Range[] | undefined) =>
        rs && or(...rs.map(([lo, hi]) => and(lo !== null ? gte(col, lo) : undefined, hi !== null ? lte(col, hi) : undefined)))
      const is = (col: AnyColumn, v: boolean | undefined) => (v === undefined ? undefined : eq(col, v))
      const where: (SQL | undefined)[] = [
        ...baseWhere(f),
        f.type && eq(t.listingType, f.type),
        f.category && eq(t.category, f.category),
        f.city ? eq(t.city, f.city) : undefined,
        f.district ? eq(t.district, f.district) : undefined,
        f.rooms && inArray(t.rooms, f.rooms),
        f.heating && inArray(t.heating, f.heating),
        inRanges(t.buildingAge, f.age),
        inRanges(t.floorNo, f.floor),
        inRanges(t.bathrooms, f.baths),
        is(t.balcony, f.balcony),
        is(t.elevator, f.elevator),
        is(t.parking, f.parking),
        is(t.furnished, f.furnished),
        is(t.inSite, f.inSite),
        is(t.creditEligible, f.credit),
        f.featured ? eq(t.featured, true) : undefined,
      ]
      // Kapanan ilanlar her sıralamada sona düşer.
      const closedLast = asc(sql`(${t.status} in ('satildi', 'kiralandi'))::int`)
      const order = {
        price_asc: [asc(t.price)],
        price_desc: [desc(t.price)],
        newest: [desc(t.createdAt)],
        area_desc: [desc(t.areaM2)],
        default: [desc(t.featured), desc(t.createdAt)],
      }[f.sort ?? 'default']
      return db.select(publicColumns).from(t).where(and(...where)).orderBy(closedLast, ...order, asc(t.id)).limit(f.limit)
    },
    /** Seçenek sayıları: seçeneği olmayan filtreler SQL'de uygulanır, gerisi computeFacets'te. */
    async facets(f: ListingFilter) {
      const rows = await db
        .select({
          listingType: t.listingType, category: t.category, city: t.city, district: t.district, rooms: t.rooms, heating: t.heating,
          buildingAge: t.buildingAge, floorNo: t.floorNo, bathrooms: t.bathrooms, balcony: t.balcony, elevator: t.elevator,
          parking: t.parking, furnished: t.furnished, inSite: t.inSite, creditEligible: t.creditEligible,
        })
        .from(t)
        .where(and(...baseWhere(f)))
      return computeFacets(rows, f)
    },
    /** İlan + portföy sorumlusu. Pasifleştirilmiş danışman sitede gösterilmez. */
    async bySlug(slug: string) {
      const [row] = await db
        .select({ listing: publicColumns, agent: publicAgent })
        .from(t)
        .leftJoin(users, and(eq(t.agentId, users.id), eq(users.active, true)))
        .where(and(eq(t.slug, slug), visible()))
        .limit(1)
      return row ? { ...row.listing, agent: row.agent } : null
    },
    /** Aynı tür ve şehirdekiler öne gelecek şekilde, ilanın kendisi hariç yayındaki 3 ilan. */
    async similar(l: SimilarTo) {
      const score = sql`(${t.category} = ${l.category})::int * 2 + (${t.city} = ${l.city})::int + (${t.listingType} = ${l.listingType})::int`
      return db.select(publicColumns).from(t).where(and(ne(t.id, l.id), inArray(t.status, ['yayinda', 'opsiyonlu']))).orderBy(desc(score), desc(t.createdAt)).limit(3)
    },
    async createLead(lead: { listingId: number; agentId: number | null; name: string; phone: string }) {
      await db.insert(leads).values({ ...lead, source: 'site', consentAt: new Date() })
    },
    /** Site haritası için: arama motorlarına verilecek ilan adresleri ve son değişiklik tarihleri. */
    async sitemap() {
      return db.select({ slug: t.slug, updatedAt: t.updatedAt }).from(t).where(inArray(t.status, ['yayinda', 'opsiyonlu'])).orderBy(desc(t.updatedAt)).limit(20000)
    },
    async locations() {
      const rows = await db.selectDistinct({ city: t.city, district: t.district }).from(t).where(visible())
      // Türkçe sıralama (İ, Ç, Ş…) veritabanının harf sırasına bırakılmaz.
      return rows.sort((a, b) => a.city.localeCompare(b.city, 'tr') || a.district.localeCompare(b.district, 'tr'))
    },
  }
}

// --- Seçenek sayıları (facet) ---

type FacetRow = Pick<
  Listing,
  | 'listingType' | 'category' | 'city' | 'district' | 'rooms' | 'heating' | 'buildingAge' | 'floorNo' | 'bathrooms'
  | 'balcony' | 'elevator' | 'parking' | 'furnished' | 'inSite' | 'creditEligible'
>

const inRanges = (v: number | null | undefined, rs: Range[] | undefined) =>
  !rs || (v != null && rs.some(([lo, hi]) => (lo === null || v >= lo) && (hi === null || v <= hi)))
const rangeKey = (v: number | null, table: Record<string, Range>) =>
  v == null ? null : (Object.keys(table).find((k) => inRanges(v, [table[k]])) ?? null)
const is = (v: boolean | null | undefined, want: boolean | undefined) => want === undefined || v === want
const flag = (v: boolean | null) => (v == null ? null : v ? '1' : '0')

/**
 * Seçeneği olan her filtre: `pass` ilanın filtreye uyup uymadığını, `key` ilanın o filtredeki seçeneğini verir.
 * Anahtarlar frontend'in beklediği facet adlarıdır.
 */
const DIMS: Record<string, { pass: (l: FacetRow, f: ListingFilter) => boolean; key: (l: FacetRow) => string | null }> = {
  type: { pass: (l, f) => !f.type || l.listingType === f.type, key: (l) => l.listingType },
  category: { pass: (l, f) => !f.category || l.category === f.category, key: (l) => l.category },
  location: {
    pass: (l, f) => (!f.city || l.city === f.city) && (!f.district || l.district === f.district),
    key: (l) => `${l.city}/${l.district}`,
  },
  rooms: { pass: (l, f) => !f.rooms || (!!l.rooms && f.rooms.includes(l.rooms)), key: (l) => l.rooms },
  heating: { pass: (l, f) => !f.heating || (!!l.heating && f.heating.includes(l.heating)), key: (l) => l.heating },
  age: { pass: (l, f) => inRanges(l.buildingAge, f.age), key: (l) => rangeKey(l.buildingAge, AGE_RANGES) },
  floor: { pass: (l, f) => inRanges(l.floorNo, f.floor), key: (l) => rangeKey(l.floorNo, FLOOR_RANGES) },
  baths: { pass: (l, f) => inRanges(l.bathrooms, f.baths), key: (l) => rangeKey(l.bathrooms, BATH_RANGES) },
  balcony: { pass: (l, f) => is(l.balcony, f.balcony), key: (l) => flag(l.balcony) },
  elevator: { pass: (l, f) => is(l.elevator, f.elevator), key: (l) => flag(l.elevator) },
  parking: { pass: (l, f) => is(l.parking, f.parking), key: (l) => flag(l.parking) },
  furnished: { pass: (l, f) => is(l.furnished, f.furnished), key: (l) => flag(l.furnished) },
  inSite: { pass: (l, f) => is(l.inSite, f.inSite), key: (l) => flag(l.inSite) },
  credit: { pass: (l, f) => is(l.creditEligible, f.credit), key: (l) => flag(l.creditEligible) },
}
const DIM_NAMES = Object.keys(DIMS)

export type Facets = Record<string, Record<string, number>>

/**
 * Her filtre için "bu seçeneği seçersem kaç ilan gelir" sayıları.
 * Bir filtrenin sayıları, o filtre dışındaki tüm seçili filtreler uygulanarak hesaplanır;
 * böylece çoklu seçimde diğer seçenekler kaybolmaz.
 */
export function computeFacets(rows: FacetRow[], f: ListingFilter): Facets {
  const facets: Facets = Object.fromEntries(DIM_NAMES.map((d) => [d, {}]))
  const bump = (d: string, l: FacetRow) => {
    const k = DIMS[d].key(l)
    if (k !== null) facets[d][k] = (facets[d][k] ?? 0) + 1
  }
  for (const l of rows) {
    const failed = DIM_NAMES.filter((d) => !DIMS[d].pass(l, f))
    if (failed.length === 0) for (const d of DIM_NAMES) bump(d, l)
    else if (failed.length === 1) bump(failed[0], l)
  }
  return facets
}
