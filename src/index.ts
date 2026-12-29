import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { purgeOldLeads } from './admin/crm'
import { admin } from './admin/routes'
import { getSettings, publicSettings } from './admin/settings'
import { createDb } from './db/client'
import type { Env } from './env'
import { listingRepo, parseFilter } from './listings'
import { ipKey, limited, record } from './ratelimit'

const app = new Hono<Env>()

// Her yanıtta: tür tahmini yok, çerçeve içinde gösterim yok, yönlendiren adres sızmaz.
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Frame-Options', 'DENY')
  c.header('Referrer-Policy', 'no-referrer')
})

// JSON gövdeleri küçük olmalı; büyük yüklemeler yalnızca çok parçalı fotoğraf/belge uçlarında.
app.use('/api/*', async (c, next) => {
  const length = Number(c.req.header('content-length') ?? 0)
  const multipart = c.req.header('content-type')?.startsWith('multipart/form-data')
  if (length > (multipart ? 60_000_000 : 200_000)) return c.json({ error: 'İstek çok büyük.' }, 413)
  await next()
})

// Her isteğe kendi veritabanı bağlantısı; yanıt gittikten sonra kapatılır.
app.use('/api/*', async (c, next) => {
  if (!c.env.DATABASE_URL) return c.json({ error: 'DATABASE_URL tanımlı değil' }, 500)
  const { db, close } = createDb(c.env.DATABASE_URL)
  c.set('db', db)
  try {
    await next()
  } finally {
    c.executionCtx.waitUntil(close())
  }
})

// Yönetim API'si: tarayıcıdan doğrudan çağrılmaz (frontend Worker'ı aracılık eder), CORS açılmaz, önbelleğe alınmaz.
app.route('/api/admin', admin)

app.use('/api/*', cors())
app.use('/api/*', async (c, next) => {
  await next()
  if (c.req.method === 'GET' && c.res.ok && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'public, max-age=60')
})

app.get('/api/health', (c) => c.json({ ok: true }))

// Sitede herkese açık ofis bilgileri (yetki belgesi no, iletişim).
app.get('/api/site', async (c) => c.json({ site: publicSettings(await getSettings(c.var.db)) }))

app.get('/api/listings', async (c) => {
  const items = await listingRepo(c.var.db).list(parseFilter(c.req.query()))
  return c.json({ items })
})

// Filtre panelindeki seçeneklerin ilan sayıları; /api/listings ile aynı parametreleri alır.
app.get('/api/facets', async (c) => {
  const facets = await listingRepo(c.var.db).facets(parseFilter(c.req.query()))
  return c.json({ facets })
})

app.get('/api/listings/:slug', async (c) => {
  const repo = listingRepo(c.var.db)
  const item = await repo.bySlug(c.req.param('slug'))
  if (!item) return c.json({ error: 'İlan bulunamadı' }, 404)
  return c.json({ item, similar: await repo.similar(item) })
})

// Detay sayfasındaki "Bilgi Al" formu.
app.post('/api/leads', async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
  const phone = typeof body.phone === 'string' ? body.phone.replace(/[^\d+]/g, '') : ''
  const slug = typeof body.slug === 'string' ? body.slug : ''
  if (name.length < 2 || name.length > 80) return c.json({ error: 'Lütfen adınızı ve soyadınızı yazın.' }, 400)
  if (!/^\+?\d{10,15}$/.test(phone)) return c.json({ error: 'Lütfen geçerli bir telefon numarası yazın.' }, 400)
  // Kişisel veri, aydınlatma metni onaylanmadan kaydedilmez.
  if (body.consent !== true) return c.json({ error: 'Devam etmek için aydınlatma metnini onaylayın.' }, 400)

  // Aynı adresten saatte en fazla 5 talep: form spam'ine ve veritabanının doldurulmasına karşı.
  const ip = `lead:ip:${await ipKey(c)}`
  if (await limited(c.var.db, ip, 5, 60)) return c.json({ error: 'Çok fazla talep gönderdiniz. Lütfen daha sonra tekrar deneyin ya da telefonla ulaşın.' }, 429)

  const repo = listingRepo(c.var.db)
  const listing = await repo.bySlug(slug)
  if (!listing) return c.json({ error: 'İlan bulunamadı' }, 404)
  await record(c.var.db, ip)
  await repo.createLead({ listingId: listing.id, agentId: listing.agentId, name, phone })
  return c.json({ ok: true }, 201)
})

app.get('/api/sitemap', async (c) => c.json({ items: await listingRepo(c.var.db).sitemap() }))

app.get('/api/locations', async (c) => {
  const items = await listingRepo(c.var.db).locations()
  return c.json({ items })
})

// Panelden yüklenen fotoğraflar. Yalnızca `public/` altı sunulur; adlar rastgele ve içerik değişmez olduğu için kalıcı önbelleklenir.
app.get('/media/*', async (c) => {
  const key = c.req.path.slice('/media/'.length)
  if (!/^[a-z0-9/_-]+\.webp$/.test(key)) return c.notFound()
  const object = await c.env.MEDIA.get(`public/${key}`)
  if (!object) return c.notFound()
  return new Response(object.body, { headers: { 'Content-Type': ['image/jpeg', 'image/png'].includes(object.httpMetadata?.contentType ?? '') ? object.httpMetadata!.contentType! : 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', ETag: object.httpEtag, 'X-Content-Type-Options': 'nosniff' } })
})

app.notFound((c) => c.json({ error: 'Bulunamadı' }, 404))
app.onError((err, c) => {
  console.error(err)
  return c.json({ error: 'Sunucu hatası' }, 500)
})

export default {
  fetch: app.fetch,
  /** Günlük zamanlanmış iş (wrangler.jsonc → triggers): saklama süresi dolan kaybedilmiş taleplerin kişisel verisini siler. */
  async scheduled(_event: ScheduledController, env: Env['Bindings'], ctx: ExecutionContext) {
    const { db, close } = createDb(env.DATABASE_URL)
    ctx.waitUntil(
      purgeOldLeads(db)
        .then((n) => n && console.log(`${n} eski talebin kişisel verisi silindi`))
        .finally(close),
    )
  },
}
