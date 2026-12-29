import { and, count, desc, eq, gt, gte, ilike, inArray, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm'
import { Hono } from 'hono'
import { CATEGORIES, LISTING_TYPES, ROLES, STATUSES, leads, listingEvents, listings, owners, sessions, settings, users, type Listing, type NewListing, type Role, type User } from '../db/schema'
import type { Env } from '../env'
import { clear, ipKey, limited, record, sweep } from '../ratelimit'
import { slugify } from '../slug'
import { registerAgenda } from './agenda'
import { registerCrm } from './crm'
import { resolveCoords } from './geo'
import { fail, idParam, isDay, isSuper, json, scope, serveDoc, superOnly, type Body, type C, type Parsed, normalizePhone } from './helpers'
import { PASSWORD_MIN, SESSION_DAYS, hashPassword, newToken, sha256, verifyPassword } from './auth'
import { ASSET_KEYS, getSettings, parseSettings, publicSettings, type AssetKey } from './settings'
import { STATUS_LABEL, allowedTransitions, checklist, today } from './status'

export const admin = new Hono<Env>()

const MAX_PHOTOS = 30
const LOGIN_WINDOW_MIN = 15
const LOGIN_MAX_FAILS = 5 // e-posta başına
const LOGIN_MAX_FAILS_IP = 20 // IP başına: tek adresten çok sayıda hesabı denemeyi keser

/** Şifre özeti hiçbir yanıta girmez. */
const safeUser = ({ passwordHash, ...u }: User) => ({ ...u, canLogin: !!passwordHash && !!u.email })

admin.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

// ---------- Giriş ----------

admin.post('/login', async (c) => {
  const db = c.var.db
  const body = await json(c)
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : ''
  const password = typeof body.password === 'string' ? body.password.slice(0, 200) : ''
  if (!email || !password) return fail(c, 400, 'E-posta ve şifre gerekli.')

  const emailKey = `login:email:${email}`
  const ip = `login:ip:${await ipKey(c)}`
  if ((await limited(db, emailKey, LOGIN_MAX_FAILS, LOGIN_WINDOW_MIN)) || (await limited(db, ip, LOGIN_MAX_FAILS_IP, LOGIN_WINDOW_MIN))) {
    return fail(c, 429, `Çok fazla hatalı deneme. ${LOGIN_WINDOW_MIN} dakika sonra tekrar deneyin.`)
  }

  const [user] = await db.select().from(users).where(eq(users.email, email))
  // Kullanıcı yoksa da özet hesaplanır ki yanıt süresi hesabın varlığını ele vermesin.
  const ok = await verifyPassword(password, user?.passwordHash ?? 'pbkdf2$100000$00$00')
  if (!user || !ok || !user.active) {
    await record(db, emailKey, ip)
    return fail(c, 401, 'E-posta ya da şifre hatalı.')
  }

  const token = newToken()
  await db.insert(sessions).values({ tokenHash: await sha256(token), userId: user.id, expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) })
  // Fırsat bu fırsat: eskimiş kayıtları temizle.
  await clear(db, emailKey)
  await sweep(db)
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()))
  return c.json({ token, maxAge: SESSION_DAYS * 86_400, user: safeUser(user) })
})

// Buradan sonraki her uç geçerli oturum ister.
admin.use('*', async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  if (!token) return fail(c, 401, 'Oturum gerekli.')
  const [row] = await c.var.db
    .select({ user: users, sessionId: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, await sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)))
  if (!row) return fail(c, 401, 'Oturum süresi doldu.')
  c.set('user', row.user)
  c.set('sessionId', row.sessionId)
  await next()
})


admin.post('/logout', async (c) => {
  await c.var.db.delete(sessions).where(eq(sessions.id, c.var.sessionId))
  return c.json({ ok: true })
})

// ---------- Profil ----------

admin.get('/me', (c) => c.json({ user: safeUser(c.var.user) }))

admin.put('/me', async (c) => {
  const me = c.var.user
  const body = await json(c)
  const patch = parseProfile(body)
  if ('error' in patch) return fail(c, 400, patch.error)
  const set: Partial<User> = patch.data
  if (typeof body.newPassword === 'string' && body.newPassword) {
    if (body.newPassword.length < PASSWORD_MIN) return fail(c, 400, `Yeni şifre en az ${PASSWORD_MIN} karakter olmalı.`)
    if (!(await verifyPassword(String(body.currentPassword ?? ''), me.passwordHash))) return fail(c, 400, 'Mevcut şifre hatalı.')
    set.passwordHash = await hashPassword(body.newPassword)
    // Şifre değişince diğer cihazlardaki oturumlar kapanır.
    await c.var.db.delete(sessions).where(and(eq(sessions.userId, me.id), ne(sessions.id, c.var.sessionId)))
  }
  const [user] = await c.var.db.update(users).set(set).where(eq(users.id, me.id)).returning()
  return c.json({ user: safeUser(user) })
})

function parseProfile(b: Body): { data: { name: string; title: string; phone: string } } | { error: string } {
  const name = String(b.name ?? '').trim().replace(/\s+/g, ' ')
  const title = String(b.title ?? '').trim().slice(0, 60)
  const phone = normalizePhone(b.phone)
  if (name.length < 2 || name.length > 80) return { error: 'Ad soyad 2-80 karakter olmalı.' }
  if (phone && !/^\d{10,15}$/.test(phone)) return { error: 'Telefon numarası eksik ya da hatalı görünüyor. Örnek: 0530 567 24 73' }
  return { data: { name, title: title || 'Portföy Sorumlusu', phone } }
}

/** Profil fotoğrafı: tarayıcıda 320 px kare webp'ye çevrilmiş gelir. Kendi fotoğrafı ya da (yönetici için) herhangi bir personel. */
admin.post('/users/:id/photo', async (c) => {
  const id = idParam(c)
  if (id !== c.var.user.id && !isSuper(c.var.user)) return fail(c, 403, 'Yalnızca kendi fotoğrafınızı değiştirebilirsiniz.')
  const file = (await c.req.formData()).get('photo')
  const img = file instanceof File ? await imageBytes(file, 400_000) : null
  const bytes = img?.bytes ?? null
  if (!bytes) return fail(c, 400, 'Fotoğraf okunamadı.')
  const [target] = await c.var.db.select().from(users).where(eq(users.id, id))
  if (!target) return fail(c, 404, 'Personel bulunamadı.')
  const key = `users/${id}-${crypto.randomUUID().slice(0, 8)}.webp`
  await c.env.MEDIA.put(`public/${key}`, bytes, { httpMetadata: { contentType: img!.type } })
  if (target.photo?.startsWith('/media/users/')) await c.env.MEDIA.delete(`public/${target.photo.slice('/media/'.length)}`)
  const [user] = await c.var.db.update(users).set({ photo: `/media/${key}` }).where(eq(users.id, id)).returning()
  return c.json({ user: safeUser(user) })
})

// ---------- Konum ----------

/** Portföy formundaki "harita bağlantısı yapıştır" alanı: bağlantıdan enlem/boylam. */
admin.post('/geo/resolve', async (c) => {
  const url = String((await json(c)).url ?? '').slice(0, 2000)
  if (!url.trim()) return fail(c, 400, 'Harita bağlantısını yapıştırın.')
  const result = await resolveCoords(url)
  return 'error' in result ? fail(c, 400, result.error) : c.json(result)
})

// ---------- Özet ----------

admin.get('/stats', async (c) => {
  const db = c.var.db
  const me = c.var.user
  const byStatus = await db.select({ status: listings.status, n: count() }).from(listings).where(scope(me)).groupBy(listings.status)
  const leadScope = isSuper(me) ? undefined : eq(leads.agentId, me.id)
  const [{ newLeads }] = await db.select({ newLeads: count() }).from(leads).where(and(leadScope, gte(leads.createdAt, new Date(Date.now() - 7 * 86_400_000))))
  const [{ totalLeads }] = await db.select({ totalLeads: count() }).from(leads).where(leadScope)
  const [{ staff }] = await db.select({ staff: count() }).from(users).where(eq(users.active, true))
  return c.json({
    byStatus: Object.fromEntries(STATUSES.map((s) => [s, byStatus.find((r) => r.status === s)?.n ?? 0])),
    newLeads,
    totalLeads,
    staff: isSuper(me) ? staff : null,
  })
})

// ---------- Portföyler ----------

admin.get('/listings', async (c) => {
  const me = c.var.user
  const q = c.req.query()
  const status = STATUSES.find((s) => s === q.status)
  const like = q.q?.trim() && `%${q.q.trim().slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`
  const agent = isSuper(me) && Number(q.agent) > 0 ? Number(q.agent) : undefined
  const items = await c.var.db
    .select({
      id: listings.id, slug: listings.slug, title: listings.title, status: listings.status, listingType: listings.listingType,
      category: listings.category, city: listings.city, district: listings.district, price: listings.price, image: listings.image,
      photoCount: sql<number>`(${listings.image} <> '')::int + cardinality(${listings.images})`,
      agentId: listings.agentId, agentName: users.name, featured: listings.featured, updatedAt: listings.updatedAt,
    })
    .from(listings)
    .leftJoin(users, eq(listings.agentId, users.id))
    .where(
      and(
        scope(me),
        status ? eq(listings.status, status) : ne(listings.status, 'arsiv'), // arşiv yalnızca istenince listelenir
        agent ? eq(listings.agentId, agent) : undefined,
        like ? or(ilike(listings.title, like), ilike(listings.city, like), ilike(listings.district, like)) : undefined,
      ),
    )
    .orderBy(sql`(${listings.status} = 'onay_bekliyor') desc`, desc(listings.updatedAt))
    .limit(300)
  return c.json({ items })
})

/** Portföyü getirir; danışman başkasının portföyünü "yok" olarak görür. */
async function findListing(c: C) {
  const [listing] = await c.var.db.select().from(listings).where(and(eq(listings.id, idParam(c)), scope(c.var.user)))
  return listing as Listing | undefined
}

const detail = (l: Listing, u: User) => ({ listing: l, checklist: checklist(l), transitions: allowedTransitions(l, u.role), statusLabel: STATUS_LABEL[l.status] })

admin.get('/listings/:id', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  const events = await c.var.db
    .select({ id: listingEvents.id, type: listingEvents.type, fromValue: listingEvents.fromValue, toValue: listingEvents.toValue, note: listingEvents.note, createdAt: listingEvents.createdAt, userName: users.name })
    .from(listingEvents)
    .leftJoin(users, eq(listingEvents.userId, users.id))
    .where(eq(listingEvents.listingId, l.id))
    .orderBy(desc(listingEvents.createdAt), desc(listingEvents.id))
    .limit(100)
  return c.json({ ...detail(l, c.var.user), events })
})

admin.post('/listings', async (c) => {
  const me = c.var.user
  const body = await json(c)
  const parsed = parseListing(body, me)
  if ('error' in parsed) return fail(c, 400, parsed.error)
  const data = { ...parsed.data, agentId: parsed.data.agentId ?? me.id }
  // Aynı form ikinci kez gönderilirse (geri dönüp yeniden "Kaydet", çift dokunuş, bağlantı kopması) ikinci bir
  // taslak açılmaz: son yarım saatte aynı sorumlu için aynı başlıkla açılmış taslak varsa o güncellenir.
  const [twin] = await c.var.db
    .select()
    .from(listings)
    .where(and(eq(listings.title, data.title), eq(listings.status, 'taslak'), eq(listings.agentId, data.agentId), gt(listings.createdAt, new Date(Date.now() - 30 * 60_000)), scope(me)))
    .orderBy(desc(listings.id))
    .limit(1)
  const owner = await resolveOwner(c, body, data.agentId)
  if (typeof owner === 'object' && owner) return fail(c, 400, owner.error)
  data.ownerId = owner
  if (twin) {
    const [listing] = await c.var.db.update(listings).set({ ...data, updatedAt: new Date() }).where(eq(listings.id, twin.id)).returning()
    return c.json({ ...detail(listing, me), existing: true })
  }
  // Adres (slug) id'yi içerir; önce geçici adla eklenir.
  const [created] = await c.var.db.insert(listings).values({ ...data, slug: `taslak-${crypto.randomUUID()}` }).returning()
  const [listing] = await c.var.db.update(listings).set({ slug: `${slugify(created.title)}-${created.id}` }).where(eq(listings.id, created.id)).returning()
  await c.var.db.insert(listingEvents).values({ listingId: listing.id, userId: me.id, type: 'olusturuldu' })
  return c.json(detail(listing, me), 201)
})

admin.put('/listings/:id', async (c) => {
  const me = c.var.user
  const old = await findListing(c)
  if (!old) return fail(c, 404, 'Portföy bulunamadı.')
  const body = await json(c)
  const parsed = parseListing(body, me)
  if ('error' in parsed) return fail(c, 400, parsed.error)
  const data: Partial<NewListing> = { ...parsed.data, updatedAt: new Date() }
  const owner = await resolveOwner(c, body, parsed.data.agentId ?? old.agentId)
  if (typeof owner === 'object' && owner) return fail(c, 400, owner.error)
  data.ownerId = owner
  if (data.agentId === undefined) delete data.agentId // danışman sorumluyu değiştiremez
  // Yayına girmiş ilanın adresi değişmez (paylaşılmış bağlantılar kırılmasın).
  if (!old.publishedAt) data.slug = `${slugify(parsed.data.title)}-${old.id}`
  const [listing] = await c.var.db.update(listings).set(data).where(eq(listings.id, old.id)).returning()

  const events: (typeof listingEvents.$inferInsert)[] = []
  if (listing.price !== old.price) events.push({ listingId: old.id, userId: me.id, type: 'fiyat', fromValue: String(old.price), toValue: String(listing.price) })
  if (listing.agentId !== old.agentId) events.push({ listingId: old.id, userId: me.id, type: 'devir', fromValue: String(old.agentId ?? ''), toValue: String(listing.agentId ?? '') })
  if (events.length) await c.var.db.insert(listingEvents).values(events)
  return c.json(detail(listing, me))
})

/**
 * Formdaki mal sahibi seçimi: boş → yok, sayı → mevcut kayıt (danışman yalnızca kendi eklediğini seçebilir),
 * 'new' → ownerName/ownerPhone ile yeni kayıt açılır.
 */
async function resolveOwner(c: C, b: Body, agentId: number | null | undefined): Promise<number | null | { error: string }> {
  const me = c.var.user
  if (b.ownerId === 'new') {
    const name = String(b.ownerName ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
    if (name.length < 2) return { error: 'Yeni mal sahibinin adını yazın.' }
    const phone = String(b.ownerPhone ?? '').trim().slice(0, 30)
    // Aynı kişi (ad ve telefon) bu danışmanda zaten kayıtlıysa yenisi açılmaz.
    const [same] = await c.var.db.select({ id: owners.id }).from(owners).where(and(eq(owners.agentId, agentId ?? me.id), sql`lower(${owners.name}) = lower(${name})`, eq(owners.phone, phone))).limit(1)
    if (same) return same.id
    const [owner] = await c.var.db.insert(owners).values({ name, phone, agentId: agentId ?? me.id }).returning()
    return owner.id
  }
  const id = Number(b.ownerId)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const [owner] = await c.var.db.select({ id: owners.id }).from(owners).where(and(eq(owners.id, id), ownerScope(me)))
  return owner ? owner.id : { error: 'Seçilen mal sahibi bulunamadı.' }
}
/** Danışman kendi eklediği mal sahiplerini ve kendisine ait (ör. devralınmış) portföylerin mal sahiplerini görür. */
const ownerScope = (u: User): SQL | undefined =>
  isSuper(u) ? undefined : or(eq(owners.agentId, u.id), sql`exists (select 1 from ${listings} where ${listings.ownerId} = ${owners.id} and ${listings.agentId} = ${u.id})`)

admin.post('/listings/:id/status', async (c) => {
  const me = c.var.user
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  const body = await json(c)
  const note = String(body.note ?? '').trim().slice(0, 500)
  const move = allowedTransitions(l, me.role).find((t) => t.to === body.to)
  if (!move) return fail(c, 403, 'Bu aşama değişikliğine izniniz yok.')
  if (move.blocked) return fail(c, 409, move.blocked)
  if (move.needsNote && note.length < 3) return fail(c, 400, 'Lütfen sebebini yazın.')

  const now = new Date()
  const to = move.to
  const closing = to === 'satildi' || to === 'kiralandi'
  const close = closing ? parseClosing(body) : null
  if (close && 'error' in close) return fail(c, 400, close.error)
  const [listing] = await c.var.db
    .update(listings)
    .set({
      status: to, updatedAt: now, closedAt: closing ? now : null,
      // Opsiyonlanırken bitiş tarihi verilebilir; opsiyondan çıkınca silinir.
      optionUntil: to === 'opsiyonlu' && /^\d{4}-\d{2}-\d{2}$/.test(String(body.until ?? '')) ? String(body.until) : null,
      ...(to === 'yayinda' && !l.publishedAt ? { publishedAt: now } : {}),
      ...(close && 'data' in close ? close.data : {}),
    })
    // Aynı anda iki kişi değiştirirse ikincisi boşa düşer.
    .where(and(eq(listings.id, l.id), eq(listings.status, l.status)))
    .returning()
  if (!listing) return fail(c, 409, 'Portföyün aşaması bu sırada değişti. Sayfayı yenileyin.')
  await c.var.db.insert(listingEvents).values({ listingId: l.id, userId: me.id, type: 'asama', fromValue: l.status, toValue: to, note })
  return c.json(detail(listing, me))
})

/** Kapanış bilgileri: gerçekleşen bedel zorunlu, tarih verilmezse bugün. */
export function parseClosing(b: Body): Parsed<{ closePrice: number; closeCommission: number | null; closeDate: string; closeBuyer: string; closeSecurePayment: boolean }> {
  const money = (k: string) => {
    const raw = String(b[k] ?? '').replace(/[.\s]/g, '')
    return raw === '' ? null : Number(raw)
  }
  const closePrice = money('closePrice')
  const closeCommission = money('closeCommission')
  if (!closePrice || !Number.isSafeInteger(closePrice) || closePrice <= 0 || closePrice > 2_000_000_000) return { error: 'Gerçekleşen bedeli yazın.' }
  if (closeCommission !== null && (!Number.isSafeInteger(closeCommission) || closeCommission < 0 || closeCommission > 2_000_000_000)) return { error: 'Hizmet bedeli geçerli bir tutar olmalı.' }
  return {
    data: {
      closePrice, closeCommission,
      closeDate: isDay(b.closeDate) ? b.closeDate : today(),
      closeBuyer: String(b.closeBuyer ?? '').trim().slice(0, 80),
      closeSecurePayment: b.closeSecurePayment === true || b.closeSecurePayment === 'on' || b.closeSecurePayment === '1',
    },
  }
}

/** Yalnızca hiç yayınlanmamış taslak silinebilir; diğerleri arşivlenir. */
admin.delete('/listings/:id', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  if (l.status !== 'taslak' || l.publishedAt) return fail(c, 409, 'Yalnızca hiç yayınlanmamış taslaklar silinebilir. Diğerlerini arşivleyin.')
  await c.var.db.delete(listings).where(eq(listings.id, l.id))
  await removePhotos(c, l.id, [l.image, ...l.images])
  await c.env.MEDIA.delete([l.contractDoc, l.closeDoc].filter((k): k is string => !!k))
  return c.json({ ok: true })
})

// ---------- Fotoğraflar ----------

/**
 * Tek fotoğraf yükler. Tarayıcı filigranı basıp üç boyuta küçültür (large 1600, medium 800, small 480 px, webp);
 * filigransız orijinal de `original` alanında gelir ve herkese kapalı klasöre konur.
 */
admin.post('/listings/:id/photos', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  const current = [l.image, ...l.images].filter(Boolean)
  if (current.length >= MAX_PHOTOS) return fail(c, 409, `Bir portföye en fazla ${MAX_PHOTOS} fotoğraf eklenebilir.`)

  const form = await c.req.formData()
  const pick = (k: string) => (form.get(k) instanceof File ? (form.get(k) as File) : null)
  const [large, medium, small] = await Promise.all([imageBytes(pick('large'), 2_500_000), imageBytes(pick('medium'), 900_000), imageBytes(pick('small'), 400_000)])
  if (!large || !medium || !small) return fail(c, 400, 'Fotoğraf işlenemedi. JPG, PNG ya da WebP yükleyin.')

  const name = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const base = `listings/${l.id}/${name}`
  const put = (key: string, body: ArrayBuffer, contentType: string) => c.env.MEDIA.put(key, body, { httpMetadata: { contentType } })
  await Promise.all([put(`public/${base}-1600.webp`, large.bytes, large.type), put(`public/${base}.webp`, medium.bytes, medium.type), put(`public/${base}-480.webp`, small.bytes, small.type)])
  const original = pick('original')
  if (original && original.size <= 30_000_000 && /^image\/(jpeg|png|webp)$/.test(original.type)) {
    await put(`private/${base}.${original.type.split('/')[1]}`, await original.arrayBuffer(), original.type)
  }

  const path = `/media/${base}.webp`
  // Diziye veritabanında eklenir ki aynı anda yüklenen fotoğraflar birbirini ezmesin. İlk fotoğraf kapak olur.
  const [listing] = await c.var.db
    .update(listings)
    .set({
      image: sql`case when ${listings.image} = '' then ${path} else ${listings.image} end`,
      images: sql`case when ${listings.image} = '' then ${listings.images} else array_append(${listings.images}, ${path}) end`,
      updatedAt: new Date(),
    })
    .where(eq(listings.id, l.id))
    .returning()
  return c.json({ path, ...detail(listing, c.var.user) }, 201)
})

/** Sıralama ve silme: gönderilen liste yeni sıradır (ilki kapak); listede olmayan fotoğraf silinir. */
admin.put('/listings/:id/photos', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  const current = [l.image, ...l.images].filter(Boolean)
  const body = await json(c)
  const next = Array.isArray(body.photos) ? [...new Set(body.photos.filter((p): p is string => typeof p === 'string'))] : null
  if (!next || next.some((p) => !current.includes(p))) return fail(c, 400, 'Fotoğraf listesi geçersiz. Sayfayı yenileyin.')
  const [listing] = await c.var.db.update(listings).set({ image: next[0] ?? '', images: next.slice(1), updatedAt: new Date() }).where(eq(listings.id, l.id)).returning()
  await removePhotos(c, l.id, current.filter((p) => !next.includes(p)))
  return c.json(detail(listing, c.var.user))
})

/**
 * Tarayıcıda küçültülmüş görseli imzasından doğrular: WebP ya da (WebP üretemeyen iPhone/Safari için) JPEG.
 * Dosya adı her durumda `.webp` kalır; tarayıcı türü yanıt başlığından (`type`) okur.
 */
async function imageBytes(file: File | null, maxBytes: number, allowPng = false): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  if (!file || file.size === 0 || file.size > maxBytes) return null
  const bytes = await file.arrayBuffer()
  const b = new Uint8Array(bytes.slice(0, 12))
  const head = new TextDecoder('latin1').decode(b)
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return { bytes, type: 'image/webp' }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { bytes, type: 'image/jpeg' }
  // Saydam logolar için (WebP üretemeyen tarayıcılarda) PNG de kabul edilir.
  if (allowPng && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { bytes, type: 'image/png' }
  return null
}

/** Yalnızca bu portföyün panelden yüklenmiş dosyalarını siler (demo görsellerine dokunmaz). */
async function removePhotos(c: C, listingId: number, paths: string[]) {
  const prefix = `/media/listings/${listingId}/`
  for (const p of paths.filter((p) => p.startsWith(prefix))) {
    const base = p.slice('/media/'.length, -'.webp'.length)
    const originals = await c.env.MEDIA.list({ prefix: `private/${base}.` })
    await c.env.MEDIA.delete([`public/${base}.webp`, `public/${base}-480.webp`, `public/${base}-1600.webp`, ...originals.objects.map((o) => o.key)])
  }
}

// ---------- Yetkilendirme sözleşmesi belgesi (herkese kapalı; yalnızca oturumla indirilir) ----------

const DOC_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

admin.post('/listings/:id/contract', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  const file = (await c.req.formData()).get('file')
  if (!(file instanceof File) || !DOC_TYPES[file.type]) return fail(c, 400, 'PDF, JPG, PNG ya da WebP yükleyin.')
  if (file.size === 0 || file.size > 15_000_000) return fail(c, 400, 'Belge en fazla 15 MB olabilir.')
  const key = `private/contracts/${l.id}/${crypto.randomUUID().slice(0, 12)}.${DOC_TYPES[file.type]}`
  await c.env.MEDIA.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  if (l.contractDoc) await c.env.MEDIA.delete(l.contractDoc)
  const [listing] = await c.var.db.update(listings).set({ contractDoc: key, updatedAt: new Date() }).where(eq(listings.id, l.id)).returning()
  return c.json(detail(listing, c.var.user), 201)
})

admin.get('/listings/:id/contract', async (c) => {
  const l = await findListing(c)
  return serveDoc(c, l?.contractDoc, `yetki-sozlesmesi-${1000 + (l?.id ?? 0)}`)
})

admin.delete('/listings/:id/contract', async (c) => {
  const l = await findListing(c)
  if (!l) return fail(c, 404, 'Portföy bulunamadı.')
  if (l.contractDoc) await c.env.MEDIA.delete(l.contractDoc)
  const [listing] = await c.var.db.update(listings).set({ contractDoc: null }).where(eq(listings.id, l.id)).returning()
  return c.json(detail(listing, c.var.user))
})

// ---------- Mal sahipleri ----------

admin.get('/owners', async (c) => {
  const items = await c.var.db
    .select({
      id: owners.id, name: owners.name, phone: owners.phone, email: owners.email, note: owners.note, agentId: owners.agentId, agentName: users.name,
      listingCount: sql<number>`(select count(*) from ${listings} where ${listings.ownerId} = ${owners.id})::int`,
    })
    .from(owners)
    .leftJoin(users, eq(owners.agentId, users.id))
    .where(ownerScope(c.var.user))
    .orderBy(owners.name)
    .limit(500)
  return c.json({ items })
})

admin.get('/owners/:id', async (c) => {
  const [owner] = await c.var.db.select().from(owners).where(and(eq(owners.id, idParam(c)), ownerScope(c.var.user)))
  if (!owner) return fail(c, 404, 'Mal sahibi bulunamadı.')
  const items = await c.var.db
    .select({ id: listings.id, title: listings.title, status: listings.status, price: listings.price, listingType: listings.listingType, contractEnd: listings.contractEnd })
    .from(listings)
    .where(and(eq(listings.ownerId, owner.id), scope(c.var.user)))
    .orderBy(desc(listings.updatedAt))
  return c.json({ owner, listings: items })
})

function parseOwner(b: Body): { data: { name: string; phone: string; email: string; note: string } } | { error: string } {
  const name = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
  const email = String(b.email ?? '').trim().slice(0, 120)
  if (name.length < 2) return { error: 'Ad soyad en az 2 karakter olmalı.' }
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) return { error: 'E-posta adresi geçersiz.' }
  return { data: { name, phone: String(b.phone ?? '').trim().slice(0, 30), email, note: String(b.note ?? '').trim().slice(0, 2000) } }
}

admin.post('/owners', async (c) => {
  const parsed = parseOwner(await json(c))
  if ('error' in parsed) return fail(c, 400, parsed.error)
  const [owner] = await c.var.db.insert(owners).values({ ...parsed.data, agentId: c.var.user.id }).returning()
  return c.json({ owner }, 201)
})

admin.put('/owners/:id', async (c) => {
  const parsed = parseOwner(await json(c))
  if ('error' in parsed) return fail(c, 400, parsed.error)
  const [owner] = await c.var.db.update(owners).set(parsed.data).where(and(eq(owners.id, idParam(c)), ownerScope(c.var.user))).returning()
  return owner ? c.json({ owner }) : fail(c, 404, 'Mal sahibi bulunamadı.')
})

// ---------- Ofis ayarları ----------

// Filigran ve varsayılan hizmet bedeli için tüm personel okuyabilir; yalnızca süper yönetici değiştirir.
admin.get('/settings', async (c) => c.json({ settings: await getSettings(c.var.db) }))

admin.put('/settings', superOnly, async (c) => {
  const parsed = parseSettings(await json(c), await getSettings(c.var.db))
  if ('error' in parsed) return fail(c, 400, parsed.error)
  for (const [key, value] of Object.entries(parsed.data)) {
    await c.var.db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } })
  }
  return c.json({ settings: parsed.data })
})

// Marka görselleri (logo, koyu zemin logosu, sekme simgesi, ana sayfa görseli). Tarayıcıda küçültülmüş dosya gelir.
const ASSET_LIMIT: Record<AssetKey, number> = { logo: 400_000, logoLight: 400_000, favicon: 150_000, heroImage: 1_800_000 }
const assetKey = (c: C) => ASSET_KEYS.find((k) => k === c.req.param('kind'))
const saveSetting = (c: C, key: string, value: string) => c.var.db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } })
/** Yalnızca bu uçla yüklenmiş dosya silinir; sitenin hazır dosyalarına (/logo.webp gibi) dokunulmaz. */
const dropAsset = async (c: C, path: string) => { if (path.startsWith('/media/brand/')) await c.env.MEDIA.delete(`public/${path.slice('/media/'.length)}`) }

admin.post('/settings/asset/:kind', superOnly, async (c) => {
  const kind = assetKey(c)
  if (!kind) return fail(c, 404, 'Bilinmeyen görsel türü.')
  const file = (await c.req.formData()).get('file')
  const img = file instanceof File ? await imageBytes(file, ASSET_LIMIT[kind], true) : null
  if (!img) return fail(c, 400, 'Görsel okunamadı ya da çok büyük. PNG, JPG ya da WebP yükleyin.')
  const path = `/media/brand/${kind.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}.webp`
  await c.env.MEDIA.put(`public/${path.slice('/media/'.length)}`, img.bytes, { httpMetadata: { contentType: img.type } })
  await dropAsset(c, (await getSettings(c.var.db))[kind])
  await saveSetting(c, kind, path)
  return c.json({ path }, 201)
})

admin.delete('/settings/asset/:kind', superOnly, async (c) => {
  const kind = assetKey(c)
  if (!kind) return fail(c, 404, 'Bilinmeyen görsel türü.')
  await dropAsset(c, (await getSettings(c.var.db))[kind])
  await saveSetting(c, kind, '')
  return c.json({ ok: true })
})

// ---------- Hatırlatmalar ----------

admin.get('/reminders', async (c) => {
  const db = c.var.db
  const me = c.var.user
  const live = inArray(listings.status, ['yayinda', 'opsiyonlu'])
  const soon = new Date(Date.now() + 30 * 86_400_000 + 3 * 3_600_000).toISOString().slice(0, 10) // 30 gün sonrası, Türkiye saatiyle
  const cols = { id: listings.id, title: listings.title, status: listings.status, contractEnd: listings.contractEnd, optionUntil: listings.optionUntil, eidsVerified: listings.eidsVerified, updatedAt: listings.updatedAt, agentName: users.name }
  const pick = (where: SQL | undefined) => db.select(cols).from(listings).leftJoin(users, eq(listings.agentId, users.id)).where(and(scope(me), where)).orderBy(listings.contractEnd, listings.updatedAt).limit(50)
  const [contractExpired, contractSoon, authMissing, optionExpired, stale] = await Promise.all([
    pick(and(live, lt(listings.contractEnd, today()))),
    pick(and(live, gte(listings.contractEnd, today()), lte(listings.contractEnd, soon))),
    pick(and(live, or(isNull(listings.contractEnd), eq(listings.eidsVerified, false)))),
    pick(and(eq(listings.status, 'opsiyonlu'), lt(listings.optionUntil, today()))),
    pick(and(eq(listings.status, 'yayinda'), lt(listings.updatedAt, new Date(Date.now() - 30 * 86_400_000)))),
  ])
  return c.json({ contractExpired, contractSoon, authMissing, optionExpired, stale })
})

// ---------- Personel (yalnızca süper yönetici; liste danışmana yalnızca kendisini döner) ----------

admin.get('/users', async (c) => {
  const me = c.var.user
  const rows = await c.var.db
    .select({ user: users, listings: sql<number>`(select count(*) from ${listings} where ${listings.agentId} = ${users.id} and ${listings.status} <> 'arsiv')::int` })
    .from(users)
    .where(isSuper(me) ? undefined : eq(users.id, me.id))
    .orderBy(desc(users.active), users.name)
  return c.json({ items: rows.map((r) => ({ ...safeUser(r.user), listingCount: r.listings })) })
})

admin.post('/users', superOnly, async (c) => {
  const body = await json(c)
  const profile = parseProfile(body)
  if ('error' in profile) return fail(c, 400, profile.error)
  const account = parseAccount(body)
  if ('error' in account) return fail(c, 400, account.error)
  if (!account.data.email || !account.password) return fail(c, 400, 'E-posta ve şifre gerekli.')
  const [dup] = await c.var.db.select({ id: users.id }).from(users).where(eq(users.email, account.data.email))
  if (dup) return fail(c, 409, 'Bu e-posta başka bir personelde kayıtlı.')
  const [user] = await c.var.db
    .insert(users)
    .values({ ...profile.data, ...account.data, passwordHash: await hashPassword(account.password), slug: `${slugify(profile.data.name)}-${crypto.randomUUID().slice(0, 6)}` })
    .returning()
  return c.json({ user: safeUser(user) }, 201)
})

admin.put('/users/:id', superOnly, async (c) => {
  const me = c.var.user
  const id = idParam(c)
  const [target] = await c.var.db.select().from(users).where(eq(users.id, id))
  if (!target) return fail(c, 404, 'Personel bulunamadı.')
  const body = await json(c)
  const profile = parseProfile(body)
  if ('error' in profile) return fail(c, 400, profile.error)
  const account = parseAccount(body)
  if ('error' in account) return fail(c, 400, account.error)
  const active = body.active !== false
  // Yönetici kendini kilitleyemesin.
  if (id === me.id && (!active || account.data.role !== 'superadmin')) return fail(c, 409, 'Kendi hesabınızı pasifleştiremez ya da yetkinizi düşüremezsiniz.')
  if (account.data.email) {
    const [dup] = await c.var.db.select({ id: users.id }).from(users).where(and(eq(users.email, account.data.email), ne(users.id, id)))
    if (dup) return fail(c, 409, 'Bu e-posta başka bir personelde kayıtlı.')
  }
  const set: Partial<User> = { ...profile.data, ...account.data, active }
  if (account.password) set.passwordHash = await hashPassword(account.password)
  const [user] = await c.var.db.update(users).set(set).where(eq(users.id, id)).returning()
  // Pasifleşen ya da şifresi sıfırlanan personelin açık oturumları kapanır.
  if (!active || account.password) await c.var.db.delete(sessions).where(and(eq(sessions.userId, id), ne(sessions.id, c.var.sessionId)))
  return c.json({ user: safeUser(user) })
})

function parseAccount(b: Body): { data: { email: string | null; role: Role }; password: string } | { error: string } {
  const email = String(b.email ?? '').trim().toLowerCase().slice(0, 200)
  const role = ROLES.find((r) => r === b.role) ?? 'admin'
  const password = typeof b.password === 'string' ? b.password : ''
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) return { error: 'E-posta adresi geçersiz.' }
  if (password && password.length < PASSWORD_MIN) return { error: `Şifre en az ${PASSWORD_MIN} karakter olmalı.` }
  return { data: { email: email || null, role }, password }
}

registerCrm(admin, { findListing, detail })
registerAgenda(admin)

// ---------- Portföy formu doğrulaması ----------

/** İlan başlığı ve açıklamasının çevrilebildiği diller (Türkçe asıl metindir). */
const TRANSLATION_LANGS = ['en', 'de', 'ru', 'ar'] as const

function parseListing(b: Body, me: User): { data: Omit<NewListing, 'slug'> & { title: string; agentId?: number | null } } | { error: string } {
  const text = (k: string, max: number) => String(b[k] ?? '').trim().slice(0, max)
  const optText = (k: string, max: number) => text(k, max) || null
  const int = (k: string) => {
    const raw = String(b[k] ?? '').replace(/[.\s]/g, '')
    if (raw === '') return null
    const n = Number(raw)
    return Number.isSafeInteger(n) ? n : NaN
  }
  const num = (k: string) => (b[k] === null || b[k] === undefined || b[k] === '' ? null : Number(b[k]))
  const tri = (k: string) => (b[k] === true || b[k] === '1' ? true : b[k] === false || b[k] === '0' ? false : null)
  const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(String(b[k] ?? '')) ? String(b[k]) : null)
  // Çeviriler formdan düz alanlarla gelir (title_en, description_en …); boş bırakılan dil kaydedilmez.
  const translations: Record<string, { title?: string; description?: string }> = {}
  for (const lang of TRANSLATION_LANGS) {
    const title = text(`title_${lang}`, 120)
    const description = text(`description_${lang}`, 5000)
    if (title || description) translations[lang] = { ...(title ? { title } : {}), ...(description ? { description } : {}) }
  }

  const title = text('title', 120)
  const listingType = LISTING_TYPES.find((t) => t === b.listingType)
  const category = CATEGORIES.find((t) => t === b.category)
  if (title.length < 3) return { error: 'Başlık en az 3 karakter olmalı.' }
  if (!listingType) return { error: 'İlan tipi seçin.' }
  if (!category) return { error: 'Emlak türü seçin.' }

  const ints = { price: int('price'), areaM2: int('areaM2'), floorNo: int('floorNo'), buildingAge: int('buildingAge'), bathrooms: int('bathrooms'), minPrice: int('minPrice') }
  const labels: Record<keyof typeof ints, string> = { price: 'Fiyat', areaM2: 'Metrekare', floorNo: 'Kat numarası', buildingAge: 'Bina yaşı', bathrooms: 'Banyo sayısı', minPrice: 'En düşük kabul fiyatı' }
  for (const k of Object.keys(ints) as (keyof typeof ints)[]) {
    const v = ints[k]
    if (Number.isNaN(v) || (v !== null && k !== 'floorNo' && v < 0) || (v !== null && Math.abs(v) > 2_000_000_000)) return { error: `${labels[k]} geçerli bir sayı olmalı.` }
  }
  const lat = num('lat')
  const lng = num('lng')
  if ((lat !== null && !(Math.abs(lat) <= 90)) || (lng !== null && !(Math.abs(lng) <= 180))) return { error: 'Harita konumu geçersiz.' }

  const commissionRate = b.commissionRate === '' || b.commissionRate == null ? null : Number(String(b.commissionRate).replace(',', '.'))
  if (commissionRate !== null && !(commissionRate >= 0 && commissionRate <= 20)) return { error: 'Hizmet bedeli 0-20 arası bir yüzde olmalı.' }
  const contractStart = day('contractStart')
  const contractEnd = day('contractEnd')
  if (contractStart && contractEnd && contractEnd < contractStart) return { error: 'Sözleşme bitiş tarihi başlangıçtan önce olamaz.' }

  const highlights = (Array.isArray(b.highlights) ? b.highlights : String(b.highlights ?? '').split('\n'))
    .map((h) => String(h).trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 20)

  const data: Omit<NewListing, 'slug'> & { title: string; agentId?: number | null } = {
    title, listingType, category,
    city: text('city', 60), district: text('district', 60), address: text('address', 300),
    price: ints.price ?? 0, areaM2: ints.areaM2 ?? 0,
    rooms: optText('rooms', 10), floor: optText('floor', 30), feature: optText('feature', 30), heating: optText('heating', 40),
    floorNo: ints.floorNo, buildingAge: ints.buildingAge, bathrooms: ints.bathrooms,
    balcony: tri('balcony'), elevator: tri('elevator'), parking: tri('parking'), furnished: tri('furnished'), inSite: tri('inSite'), creditEligible: tri('creditEligible'),
    description: text('description', 5000), internalNote: text('internalNote', 2000),
    highlights, lat, lng, translations,
    contractStart, contractEnd, contractExclusive: tri('contractExclusive'),
    deedBlock: text('deedBlock', 20), deedParcel: text('deedParcel', 20), deedUnit: text('deedUnit', 20), propertyNo: text('propertyNo', 30), deedStatus: optText('deedStatus', 40),
    eidsVerified: b.eidsVerified === true || b.eidsVerified === 'on' || b.eidsVerified === '1', eidsDate: day('eidsDate'),
    minPrice: ints.minPrice, commissionRate,
    keyHolder: text('keyHolder', 80), tenantOccupied: tri('tenantOccupied'), showingNote: text('showingNote', 300),
  }
  // Öne çıkarma ve sorumlu atama yalnızca süper yöneticide.
  if (isSuper(me)) {
    data.featured = b.featured === true || b.featured === '1' || b.featured === 'on'
    const agentId = Number(b.agentId)
    if (Number.isSafeInteger(agentId) && agentId > 0) data.agentId = agentId
  }
  return { data }
}
