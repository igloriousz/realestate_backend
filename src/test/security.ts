// Veri gizliliği ve yetki testi. Çalışan lokal sunucuya (npm run dev) ve lokal veritabanına karşı koşar:
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:security
// İki geçici danışman açar, birinin diğerinin verisine hiçbir yoldan ulaşamadığını doğrular, sonra kendi kayıtlarını siler.
// Canlı veritabanına karşı ÇALIŞTIRMAYIN: test kayıtları oluşturur ve hız sınırı kayıtlarını temizler.
import { eq, inArray, like, or } from 'drizzle-orm'
import { createDb } from '../db/client'
import { leads, listings, owners, rateEvents, showings, users } from '../db/schema'

const API = process.env.API_URL ?? 'http://localhost:8787'
const { ADMIN_EMAIL, ADMIN_PASSWORD, DATABASE_URL } = process.env
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('ADMIN_EMAIL ve ADMIN_PASSWORD (süper yönetici) gerekli')
if (!DATABASE_URL || !/localhost|127\.0\.0\.1/.test(DATABASE_URL)) throw new Error('Bu test yalnızca lokal veritabanına karşı çalışır')

const TAG = '[güvenlik testi]'
const PRIVATE = ['address', 'internalNote', 'ownerId', 'contractStart', 'contractEnd', 'contractExclusive', 'contractDoc', 'deedBlock', 'deedParcel', 'deedUnit', 'propertyNo', 'deedStatus', 'eidsVerified', 'eidsDate', 'minPrice', 'commissionRate', 'keyHolder', 'tenantOccupied', 'showingNote', 'optionUntil', 'closePrice', 'closeDate', 'closeBuyer', 'closeCommission', 'closeDoc', 'closeSecurePayment']

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? ` → ${detail}` : ''}`)
}

type Res = { status: number; body: any; headers: Headers }
async function call(path: string, opts: { token?: string; method?: string; json?: unknown; raw?: RequestInit } = {}): Promise<Res> {
  const headers: Record<string, string> = {}
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(API + path, { method: opts.method ?? (opts.json !== undefined ? 'POST' : 'GET'), headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined, ...opts.raw })
  const text = await res.text()
  let body: any = text
  try { body = JSON.parse(text) } catch {}
  return { status: res.status, body, headers: res.headers }
}
const login = async (email: string, password: string) => (await call('/api/admin/login', { json: { email, password } })).body.token as string
/** Yetkisiz erişim "yok" (404) ya da "yasak" (401/403) dönmeli; asla 2xx değil. */
const denied = (r: Res) => [401, 403, 404].includes(r.status)

const { db, close } = createDb(DATABASE_URL)
async function cleanup() {
  const testUsers = await db.select({ id: users.id }).from(users).where(like(users.email, '%@guvenlik.test'))
  const ids = testUsers.map((u) => u.id)
  const testListings = await db.select({ id: listings.id }).from(listings).where(like(listings.title, `${TAG}%`))
  if (testListings.length) await db.delete(showings).where(inArray(showings.listingId, testListings.map((l) => l.id)))
  await db.delete(leads).where(like(leads.name, `${TAG}%`))
  await db.delete(listings).where(like(listings.title, `${TAG}%`))
  await db.delete(owners).where(like(owners.name, `${TAG}%`))
  if (ids.length) await db.delete(users).where(inArray(users.id, ids))
  await db.delete(rateEvents).where(or(like(rateEvents.key, 'login:%'), like(rateEvents.key, 'lead:%')))
}

try {
  await cleanup()
  const superToken = await login(ADMIN_EMAIL, ADMIN_PASSWORD)
  if (!superToken) throw new Error('Süper yönetici girişi başarısız; sunucu çalışıyor mu, bilgiler doğru mu?')

  // --- Hazırlık: iki danışman, A'nın portföyü, mal sahibi, talebi, gösterimi ---
  const mk = async (n: string) => {
    const email = `${n}@guvenlik.test`
    const r = await call('/api/admin/users', { token: superToken, json: { name: `${TAG} ${n}`, email, password: 'guvenlik-testi-1', role: 'admin' } })
    return { id: r.body.user.id as number, token: await login(email, 'guvenlik-testi-1') }
  }
  const A = await mk('a')
  const B = await mk('b')
  const owner = (await call('/api/admin/owners', { token: A.token, json: { name: `${TAG} Malik`, phone: '05550000000' } })).body.owner
  const listing = (await call('/api/admin/listings', { token: A.token, json: { title: `${TAG} A'nın portföyü`, listingType: 'satilik', category: 'konut', ownerId: String(owner.id), minPrice: '900000', internalNote: 'gizli not' } })).body.listing
  const lead = (await call('/api/admin/leads', { token: A.token, json: { name: `${TAG} Müşteri`, phone: '05551112233', listingId: listing.id, note: 'gizli' } })).body.lead
  const showing = (await call('/api/admin/showings', { token: A.token, json: { listingId: listing.id, leadId: lead.id, shownAt: new Date().toISOString() } })).body.showing
  check('hazırlık: A kayıtlarını oluşturdu', !!(owner?.id && listing?.id && lead?.id && showing?.id))

  // --- 0. Ajanda: randevu yalnızca sahibine ve süper yöneticiye açık ---
  const when = new Date(Date.now() + 2 * 86_400_000).toISOString()
  const appt = (await call('/api/admin/appointments', { token: A.token, json: { type: 'sunum', listingId: listing.id, leadId: lead.id, startsAt: when, note: 'gizli randevu notu', remindMinutes: [1440, 60, 7] } })).body.item
  check('hazırlık: A randevu oluşturdu', !!appt?.id && appt.agentId === A.id && JSON.stringify(appt.remindMinutes) === '[1440,60]', JSON.stringify(appt))
  check('oturumsuz randevu listesi kapalı', (await call('/api/admin/appointments')).status === 401 && (await call(`/api/admin/appointments/${appt.id}`)).status === 401)
  const bList = await call('/api/admin/appointments', { token: B.token })
  check("B'nin ajandasında A'nın randevusu yok", bList.status === 200 && !(bList.body.items as any[]).some((i) => i.id === appt.id))
  check("B, A'yı süzerek de göremez", !((await call(`/api/admin/appointments?agent=${A.id}`, { token: B.token })).body.items as any[]).length)
  check("B, A'nın randevusunu açamaz", denied(await call(`/api/admin/appointments/${appt.id}`, { token: B.token })))
  check("B, A'nın randevusunu değiştiremez", denied(await call(`/api/admin/appointments/${appt.id}`, { token: B.token, method: 'PUT', json: { startsAt: when, title: 'ele geçirildi' } })))
  check("B, A'nın randevusunu kapatamaz", denied(await call(`/api/admin/appointments/${appt.id}/status`, { token: B.token, json: { status: 'iptal' } })))
  check("B, A'nın randevusunu silemez", denied(await call(`/api/admin/appointments/${appt.id}`, { token: B.token, method: 'DELETE' })))
  check("B, A'nın portföyüne randevu bağlayamaz", (await call('/api/admin/appointments', { token: B.token, json: { listingId: listing.id, startsAt: when } })).status === 400)
  check("B, A'nın talebine randevu bağlayamaz", (await call('/api/admin/appointments', { token: B.token, json: { leadId: lead.id, startsAt: when } })).status === 400)
  const forged = (await call('/api/admin/appointments', { token: B.token, json: { agentId: A.id, title: 'başkasına yazma denemesi', startsAt: when } })).body.item
  check('danışman başkası adına randevu açamaz', forged?.agentId === B.id, String(forged?.agentId))
  const sList = await call(`/api/admin/appointments?agent=${A.id}`, { token: superToken })
  check('süper yönetici randevuyu görür', (sList.body.items as any[]).some((i) => i.id === appt.id))
  const done = await call(`/api/admin/appointments/${appt.id}/status`, { token: A.token, json: { status: 'yapildi', result: 'beğendi' } })
  const again = await call(`/api/admin/appointments/${appt.id}/status`, { token: A.token, json: { status: 'yapildi' } })
  check('yapılan sunum bir kez gösterim kaydına dönüşür', done.body.showingCreated === true && again.body.showingCreated === false && again.body.item.showingId === done.body.item.showingId)
  check('geçersiz tarihli randevu reddedilir', (await call('/api/admin/appointments', { token: A.token, json: { startsAt: 'yarın' } })).status === 400)

  // --- 1. Oturumsuz: yönetim API'sinin tamamı kapalı ---
  const adminGets = ['/me', '/stats', '/listings', `/listings/${listing.id}`, `/listings/${listing.id}/contract`, `/listings/${listing.id}/closing-doc`, `/listings/${listing.id}/showings`, '/owners', `/owners/${owner.id}`, '/leads', `/leads/${lead.id}`, `/showings/${showing.id}/doc`, '/users', '/settings', '/reminders', '/lead-reminders', '/reports']
  for (const p of adminGets) {
    const r = await call(`/api/admin${p}`)
    check(`oturumsuz GET ${p}`, r.status === 401, String(r.status))
  }
  for (const token of ['x', 'a'.repeat(64), `${superToken.slice(0, 63)}0`]) {
    const r = await call('/api/admin/me', { token })
    check('geçersiz belirteç reddedilir', r.status === 401, String(r.status))
  }

  // --- 2. Site API'si gizli alan döndürmez ---
  const pub = await call('/api/listings?limit=60')
  const leakedList = (pub.body.items as any[]).flatMap((i) => Object.keys(i)).filter((k) => PRIVATE.includes(k))
  check('site listesi gizli alan içermez', leakedList.length === 0, [...new Set(leakedList)].join(','))
  check('taslak sitede listelenmez', !(pub.body.items as any[]).some((i) => i.id === listing.id))
  check('taslak sitede adresle açılmaz', (await call(`/api/listings/${listing.slug}`)).status === 404)
  const first = (pub.body.items as any[])[0]
  if (first) {
    const one = await call(`/api/listings/${first.slug}`)
    const leaked = [...Object.keys(one.body.item), ...(one.body.similar as any[]).flatMap((i) => Object.keys(i))].filter((k) => PRIVATE.includes(k))
    check('site detayı gizli alan içermez', leaked.length === 0, [...new Set(leaked)].join(','))
    const agentKeys = Object.keys(one.body.item.agent ?? {}).sort().join(',')
    check('sitede danışmanın e-postası ve şifre özeti yok', !one.body.item.agent || agentKeys === 'id,name,phone,photo,slug,title', agentKeys)
  }
  check('kapalı klasör medya ucundan açılmaz', (await call('/media/private/contracts/1/x.pdf')).status === 404 && (await call('/media/..%2Fprivate%2Fx.webp')).status === 404)

  // --- 3. Danışman B, A'nın hiçbir kaydına ulaşamaz ---
  const t = B.token
  const attempts: [string, Res][] = [
    ['portföyü görme', await call(`/api/admin/listings/${listing.id}`, { token: t })],
    ['portföyü değiştirme', await call(`/api/admin/listings/${listing.id}`, { token: t, method: 'PUT', json: { title: 'ele geçirildi', listingType: 'satilik', category: 'konut' } })],
    ['portföyü silme', await call(`/api/admin/listings/${listing.id}`, { token: t, method: 'DELETE' })],
    ['aşama değiştirme', await call(`/api/admin/listings/${listing.id}/status`, { token: t, json: { to: 'arsiv', note: 'xxx' } })],
    ['fotoğraf sırası', await call(`/api/admin/listings/${listing.id}/photos`, { token: t, method: 'PUT', json: { photos: [] } })],
    ['sözleşme belgesi', await call(`/api/admin/listings/${listing.id}/contract`, { token: t })],
    ['sözleşme silme', await call(`/api/admin/listings/${listing.id}/contract`, { token: t, method: 'DELETE' })],
    ['kapanış belgesi', await call(`/api/admin/listings/${listing.id}/closing-doc`, { token: t })],
    ['kapanış düzeltme', await call(`/api/admin/listings/${listing.id}/closing`, { token: t, method: 'PUT', json: { closePrice: '1' } })],
    ['gösterim listesi', await call(`/api/admin/listings/${listing.id}/showings`, { token: t })],
    ['mal sahibini görme', await call(`/api/admin/owners/${owner.id}`, { token: t })],
    ['mal sahibini değiştirme', await call(`/api/admin/owners/${owner.id}`, { token: t, method: 'PUT', json: { name: 'ele geçirildi' } })],
    ['talebi görme', await call(`/api/admin/leads/${lead.id}`, { token: t })],
    ['talebi değiştirme', await call(`/api/admin/leads/${lead.id}`, { token: t, method: 'PUT', json: { name: 'ele geçirildi', phone: '05550000000' } })],
    ['talep aşaması', await call(`/api/admin/leads/${lead.id}/status`, { token: t, json: { to: 'kazanildi' } })],
    ['talebe not', await call(`/api/admin/leads/${lead.id}/notes`, { token: t, json: { text: 'sızma' } })],
    ['gösterim belgesi', await call(`/api/admin/showings/${showing.id}/doc`, { token: t })],
    ['gösterim silme', await call(`/api/admin/showings/${showing.id}`, { token: t, method: 'DELETE' })],
  ]
  for (const [name, r] of attempts) check(`B: A'nın kaydında ${name} engellenir`, denied(r), String(r.status))

  const lists = await Promise.all(['/listings', '/owners', '/leads'].map((p) => call(`/api/admin${p}`, { token: t })))
  check('B listelerinde A kaydı yok', lists.every((r) => JSON.stringify(r.body).includes(TAG) === false))
  const bUsers = await call('/api/admin/users', { token: t })
  check('B personel listesinde yalnızca kendisi', bUsers.body.items.length === 1 && bUsers.body.items[0].id === B.id)
  check('personel yanıtında şifre özeti yok', !JSON.stringify(bUsers.body).includes('passwordHash') && !JSON.stringify(bUsers.body).includes('pbkdf2'))
  const rep = await call('/api/admin/reports', { token: t })
  check('B raporunda yalnızca kendisi', rep.body.rows.length === 1 && rep.body.rows[0].id === B.id)

  // B, A'nın kayıtlarını kendi kayıtlarına bağlayamaz
  check("B, A'nın mal sahibini portföye bağlayamaz", (await call('/api/admin/listings', { token: t, json: { title: `${TAG} B`, listingType: 'satilik', category: 'konut', ownerId: String(owner.id) } })).status === 400)
  check("B, A'nın portföyüne talep bağlayamaz", (await call('/api/admin/leads', { token: t, json: { name: `${TAG} x`, phone: '05550000000', listingId: listing.id } })).status === 400)
  check("B, A'nın portföyüne gösterim ekleyemez", (await call('/api/admin/showings', { token: t, json: { listingId: listing.id, customerName: 'x y', shownAt: new Date().toISOString() } })).status === 400)

  // --- 4. Yetki yükseltme ---
  check('danışman personel ekleyemez', (await call('/api/admin/users', { token: t, json: { name: 'x y', email: 'z@guvenlik.test', password: '12345678', role: 'superadmin' } })).status === 403)
  check('danışman başkasını düzenleyemez', (await call(`/api/admin/users/${A.id}`, { token: t, method: 'PUT', json: { name: 'x y', role: 'superadmin' } })).status === 403)
  check('danışman ayar değiştiremez', (await call('/api/admin/settings', { token: t, method: 'PUT', json: { licenseNo: 'x' } })).status === 403)
  await call('/api/admin/me', { token: t, method: 'PUT', json: { name: `${TAG} b`, role: 'superadmin', email: 'ele@gecirildi', active: true } })
  const me = (await call('/api/admin/me', { token: t })).body.user
  check('profil güncellemesi rolü ve e-postayı değiştiremez', me.role === 'admin' && me.email === 'b@guvenlik.test')
  const own = (await call('/api/admin/listings', { token: t, json: { title: `${TAG} B'nin portföyü`, listingType: 'satilik', category: 'konut', agentId: A.id, featured: 'on' } })).body
  check('danışman sorumluyu ve öne çıkarmayı kendisi atayamaz', own.listing.agentId === B.id && own.listing.featured === false)
  check('danışman doğrudan yayınlayamaz', (await call(`/api/admin/listings/${own.listing.id}/status`, { token: t, json: { to: 'yayinda' } })).status === 403)
  check("danışman başkasının fotoğrafını değiştiremez", (await call(`/api/admin/users/${A.id}/photo`, { token: t, raw: { method: 'POST', body: new FormData(), headers: { Authorization: `Bearer ${t}` } } })).status === 403)

  // --- 5. Oturum ---
  await call(`/api/admin/users/${B.id}`, { token: superToken, method: 'PUT', json: { name: `${TAG} b`, email: 'b@guvenlik.test', role: 'admin', active: false } })
  check('pasifleştirilen personelin oturumu düşer', (await call('/api/admin/me', { token: t })).status === 401)
  check('pasif personel giriş yapamaz', (await call('/api/admin/login', { json: { email: 'b@guvenlik.test', password: 'guvenlik-testi-1' } })).status === 401)
  await call('/api/admin/logout', { token: A.token, method: 'POST' })
  check('çıkıştan sonra belirteç geçersiz', (await call('/api/admin/me', { token: A.token })).status === 401)

  // --- 6. Kaba kuvvet ve girdi ---
  let last = 0
  for (let i = 0; i < 6; i++) last = (await call('/api/admin/login', { json: { email: 'yok@guvenlik.test', password: `yanlis-${i}` } })).status
  check('5 hatalı girişten sonra kilit', last === 429, String(last))
  const noUser = await call('/api/admin/login', { json: { email: 'hic-yok@guvenlik.test', password: 'x' } })
  const badPass = await call('/api/admin/login', { json: { email: ADMIN_EMAIL, password: 'kesinlikle-yanlis' } })
  check('olmayan hesap ile yanlış şifre aynı yanıtı verir', noUser.status === 401 && JSON.stringify(noUser.body) === JSON.stringify(badPass.body))
  check('onaysız site formu reddedilir', (await call('/api/leads', { json: { slug: first?.slug, name: 'Ad Soyad', phone: '05550000000' } })).status === 400)
  const inj = await call(`/api/admin/listings?q=${encodeURIComponent("' OR 1=1; --%_")}`, { token: superToken })
  check('arama girdisi sorguyu bozmaz', inj.status === 200 && Array.isArray(inj.body.items))
  check('büyük JSON gövdesi reddedilir', (await call('/api/leads', { raw: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(300_000) }) } })).status === 413)

  // --- 7. Başlıklar ---
  const h = (await call('/api/admin/me', { token: superToken })).headers
  check('yönetim yanıtı önbelleğe alınmaz', h.get('cache-control') === 'no-store')
  check('güvenlik başlıkları var', h.get('x-content-type-options') === 'nosniff' && h.get('x-frame-options') === 'DENY')
  check('yönetim API\'si tarayıcıdan başka siteye açık değil (CORS yok)', h.get('access-control-allow-origin') === null)
  await call('/api/admin/logout', { token: superToken, method: 'POST' })
} finally {
  await cleanup()
  await close()
}

console.log(`\n${passed} kontrol geçti, ${failures.length} başarısız`)
for (const f of failures) console.log(`  ✗ ${f}`)
process.exit(failures.length ? 1 : 0)
