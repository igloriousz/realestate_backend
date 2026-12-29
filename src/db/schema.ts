import { sql } from 'drizzle-orm'
import { boolean, date, doublePrecision, index, integer, pgTable, serial, text, timestamp, jsonb } from 'drizzle-orm/pg-core'

export const LISTING_TYPES = ['satilik', 'kiralik', 'gunluk'] as const
export const CATEGORIES = ['konut', 'isyeri', 'arsa', 'villa', 'proje', 'diger'] as const
export const ROLES = ['superadmin', 'admin'] as const
/** Portföy aşamaları. Akış ve kimin hangi geçişi yapabildiği: src/admin/status.ts */
export const STATUSES = ['taslak', 'onay_bekliyor', 'yayinda', 'opsiyonlu', 'satildi', 'kiralandi', 'pasif', 'arsiv'] as const
/** Talep aşamaları. */
export const LEAD_STATUSES = ['yeni', 'arandi', 'gosterim', 'teklif', 'kazanildi', 'kaybedildi'] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]
export type ListingType = (typeof LISTING_TYPES)[number]
export type Category = (typeof CATEGORIES)[number]
export type Role = (typeof ROLES)[number]
export type Status = (typeof STATUSES)[number]

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

/**
 * Personel: süper yönetici ve danışmanlar (admin). Sitedeki "portföy sorumlusu" kartı da buradan gelir.
 * E-postası ve şifresi olmayan kayıt giriş yapamaz (demo danışmanlar).
 */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  title: text('title').notNull().default('Portföy Sorumlusu'),
  phone: text('phone').notNull().default(''), // uluslararası biçim, yalnızca rakam: 905xxxxxxxxx
  photo: text('photo'),
  email: text('email').unique(), // küçük harfle saklanır
  passwordHash: text('password_hash'),
  role: text('role').$type<Role>().notNull().default('admin'),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
})

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    /** Çerezdeki belirtecin SHA-256 özeti; belirtecin kendisi saklanmaz. */
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
)

/**
 * Hız sınırı kayıtları: başarısız girişler (e-posta ve IP başına) ve sitedeki form gönderimleri (IP başına).
 * `key` örnekleri: login:email:a@b.com, login:ip:<özet>, lead:ip:<özet>. IP'nin kendisi değil, özeti saklanır.
 */
export const rateEvents = pgTable(
  'rate_events',
  {
    id: serial('id').primaryKey(),
    key: text('key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('rate_events_key_idx').on(t.key, t.createdAt)],
)

/** Mal sahipleri. Danışman yalnızca kendi eklediklerini görür. */
export const owners = pgTable(
  'owners',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    phone: text('phone').notNull().default(''),
    email: text('email').notNull().default(''),
    note: text('note').notNull().default(''),
    /** Kaydı ekleyen danışman. */
    agentId: integer('agent_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('owners_agent_idx').on(t.agentId)],
)

/** Ofis ayarları: anahtar → değer. Geçerli anahtarlar: src/admin/settings.ts */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const listings = pgTable(
  'listings',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    listingType: text('listing_type').$type<ListingType>().notNull(),
    category: text('category').$type<Category>().notNull(),
    city: text('city').notNull().default(''),
    district: text('district').notNull().default(''),
    price: integer('price').notNull().default(0), // TL; kiralıkta aylık, günlük kiralıkta gecelik
    rooms: text('rooms'),
    areaM2: integer('area_m2').notNull().default(0),
    floor: text('floor'),
    feature: text('feature'),
    // Filtre alanları. Arsa gibi ilanlarda geçersiz olanlar null kalır.
    floorNo: integer('floor_no'), // 0 = giriş/zemin, eksi = bodrum
    buildingAge: integer('building_age'),
    bathrooms: integer('bathrooms'),
    heating: text('heating'),
    balcony: boolean('balcony'),
    elevator: boolean('elevator'),
    parking: boolean('parking'),
    furnished: boolean('furnished'),
    inSite: boolean('in_site'),
    creditEligible: boolean('credit_eligible'),
    /** Portföy sorumlusu. */
    agentId: integer('agent_id').references(() => users.id, { onDelete: 'set null' }),
    /** Kapak görseli; fotoğrafsız taslakta boş. */
    image: text('image').notNull().default(''),
    /** Kapak dışındaki galeri fotoğrafları, sırasıyla. */
    images: text('images').array().notNull().default(sql`'{}'::text[]`),
    /** "Öne çıkan özellikler" listesi (serbest metin). */
    highlights: text('highlights').array().notNull().default(sql`'{}'::text[]`),
    /** İsteğe bağlı çeviriler: { en: { title, description }, de: …, ru: …, ar: … }. Boş dilde Türkçe gösterilir. Sitede herkese açıktır. */
    translations: jsonb('translations').$type<Record<string, { title?: string; description?: string }>>().notNull().default({}),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    featured: boolean('featured').notNull().default(false),
    description: text('description').notNull().default(''),
    // --- Yalnızca yönetim panelinde ---
    status: text('status').$type<Status>().notNull().default('taslak'),
    /** Açık adres; sitede gösterilmez. */
    address: text('address').notNull().default(''),
    /** Danışmanın kendine ve yöneticiye notu. */
    internalNote: text('internal_note').notNull().default(''),
    ownerId: integer('owner_id').references(() => owners.id, { onDelete: 'set null' }),
    // Yetkilendirme sözleşmesi (Taşınmaz Ticareti Hakkında Yönetmelik)
    contractStart: date('contract_start'),
    contractEnd: date('contract_end'),
    contractExclusive: boolean('contract_exclusive'),
    /** Sözleşme taramasının R2'deki kapalı anahtarı. */
    contractDoc: text('contract_doc'),
    // Tapu ve EİDS
    deedBlock: text('deed_block').notNull().default(''), // ada
    deedParcel: text('deed_parcel').notNull().default(''), // parsel
    deedUnit: text('deed_unit').notNull().default(''), // bağımsız bölüm
    propertyNo: text('property_no').notNull().default(''), // taşınmaz numarası
    deedStatus: text('deed_status'),
    eidsVerified: boolean('eids_verified').notNull().default(false),
    eidsDate: date('eids_date'),
    /** Mal sahibinin kabul edeceği en düşük fiyat. */
    minPrice: integer('min_price'),
    /** Hizmet bedeli oranı (%). */
    commissionRate: doublePrecision('commission_rate'),
    // Saha bilgisi
    keyHolder: text('key_holder').notNull().default(''),
    tenantOccupied: boolean('tenant_occupied'),
    showingNote: text('showing_note').notNull().default(''),
    /** Opsiyonun (kaporanın) geçerlilik tarihi. */
    optionUntil: date('option_until'),
    // Kapanış (satıldı / kiralandı)
    closePrice: integer('close_price'),
    closeDate: date('close_date'),
    closeBuyer: text('close_buyer').notNull().default(''),
    /** Alınan hizmet bedeli (₺). */
    closeCommission: integer('close_commission'),
    /** Alım satıma aracılık / kira sözleşmesinin R2'deki kapalı anahtarı. */
    closeDoc: text('close_doc'),
    closeSecurePayment: boolean('close_secure_payment'),
    /** İlk yayına alınma; bundan sonra adres (slug) değişmez. */
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** Satıldı/kiralandı tarihi; sitede 30 gün rozetle gösterilir. */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    index('listings_filter_idx').on(t.status, t.listingType, t.category, t.city, t.district),
    index('listings_price_idx').on(t.price),
    index('listings_created_idx').on(t.createdAt),
    index('listings_agent_idx').on(t.agentId),
    index('listings_owner_idx').on(t.ownerId),
  ],
)

/** Portföyün işlem geçmişi: aşama değişiklikleri, fiyat değişikliği, devir. */
export const listingEvents = pgTable(
  'listing_events',
  {
    id: serial('id').primaryKey(),
    listingId: integer('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 'olusturuldu' | 'asama' | 'fiyat' | 'devir' */
    type: text('type').notNull(),
    fromValue: text('from_value'),
    toValue: text('to_value'),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [index('listing_events_listing_idx').on(t.listingId, t.createdAt)],
)

/** Talepler: sitedeki "Bilgi Al" formundan gelenler ve panelden elle girilenler. */
export const leads = pgTable(
  'leads',
  {
    id: serial('id').primaryKey(),
    listingId: integer('listing_id').references(() => listings.id, { onDelete: 'set null' }),
    /** Talebi takip eden danışman. */
    agentId: integer('agent_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    status: text('status').$type<LeadStatus>().notNull().default('yeni'),
    source: text('source').$type<'site' | 'elle'>().notNull().default('site'),
    /** Sonraki adımın tarihi (arama, gösterim); geçince Özet'te hatırlatılır. */
    nextActionAt: date('next_action_at'),
    lostReason: text('lost_reason').notNull().default(''),
    /** Sitedeki formda aydınlatma metninin onaylandığı an. */
    consentAt: timestamp('consent_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('leads_agent_idx').on(t.agentId, t.status)],
)

/** Talep üzerindeki notlar ve aşama değişiklikleri. */
export const leadNotes = pgTable(
  'lead_notes',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 'not' | 'asama' */
    type: text('type').notNull().default('not'),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('lead_notes_lead_idx').on(t.leadId, t.createdAt)],
)

/** Gösterim (yer gösterme) kayıtları. */
export const showings = pgTable(
  'showings',
  {
    id: serial('id').primaryKey(),
    listingId: integer('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
    leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    agentId: integer('agent_id').references(() => users.id, { onDelete: 'set null' }),
    customerName: text('customer_name').notNull(),
    shownAt: timestamp('shown_at', { withTimezone: true }).notNull(),
    result: text('result').notNull().default(''),
    /** İmzalı yer gösterme belgesinin R2'deki kapalı anahtarı. */
    doc: text('doc'),
    createdAt: createdAt(),
  },
  (t) => [index('showings_listing_idx').on(t.listingId, t.shownAt), index('showings_lead_idx').on(t.leadId)],
)

export const APPOINTMENT_TYPES = ['sunum', 'tapu', 'arama', 'toplanti', 'diger'] as const
export const APPOINTMENT_STATUSES = ['planli', 'yapildi', 'iptal'] as const
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number]
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]

/** Ajanda: danışmanın ileri tarihli işleri (sunum, tapu randevusu, arama). Yalnızca sahibi ve süper yönetici görür. */
export const appointments = pgTable(
  'appointments',
  {
    id: serial('id').primaryKey(),
    agentId: integer('agent_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    listingId: integer('listing_id').references(() => listings.id, { onDelete: 'set null' }),
    leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    type: text('type').$type<AppointmentType>().notNull().default('sunum'),
    title: text('title').notNull(),
    customerName: text('customer_name').notNull().default(''),
    location: text('location').notNull().default(''),
    note: text('note').notNull().default(''),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** Başlangıçtan kaç dakika önce hatırlatılacağı (ör. 1440 = 1 gün önce). */
    remindMinutes: integer('remind_minutes').array().notNull().default([1440, 60]),
    status: text('status').$type<AppointmentStatus>().notNull().default('planli'),
    /** "Yapıldı" denince oluşan gösterim kaydı. */
    showingId: integer('showing_id').references(() => showings.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('appointments_agent_idx').on(t.agentId, t.startsAt)],
)

export type Listing = typeof listings.$inferSelect
export type Appointment = typeof appointments.$inferSelect
export type NewListing = typeof listings.$inferInsert
export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type Owner = typeof owners.$inferSelect
export type Lead = typeof leads.$inferSelect
