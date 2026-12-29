// Demo danışmanları ve ilanları yükler. Kullanım: npm run db:seed  (DATABASE_URL .dev.vars'tan okunur)
import { mockAgents, mockListings } from '../data/mock'
import { createDb } from './client'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { listings, owners, users } from './schema'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL tanımlı değil')
const { db, close } = createDb(url)

await db.insert(users).values(mockAgents.map(({ id, ...a }) => a)).onConflictDoNothing({ target: users.slug })
// Demo verisindeki danışman id'lerini veritabanındaki gerçek id'lere çevir.
const dbUsers = await db.select({ id: users.id, slug: users.slug }).from(users)
const agentId = (mockId: number) => dbUsers.find((u) => u.slug === mockAgents.find((m) => m.id === mockId)?.slug)?.id ?? null

const rows = mockListings().map(({ id, ...rest }) => ({ ...rest, agentId: agentId(rest.agentId) }))
const res = await db.insert(listings).values(rows).onConflictDoNothing({ target: listings.slug }).returning({ slug: listings.slug })
console.log(`${res.length} ilan eklendi (${rows.length - res.length} zaten vardı)`)

// --- Demo mal sahipleri, yetki sözleşmeleri ve tapu/EİDS bilgisi (yalnızca henüz mal sahibi atanmamış demo ilanlara) ---
// İsimler ve numaralar gerçek değildir. Hatırlatmalar görünsün diye birkaç sözleşme bitmiş ya da bitmek üzere.
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const demoOwners = ['Ayşe Demirtaş', 'Mehmet Karaca', 'Zeynep Aksoy', 'Hakan Öztürk', 'Elif Şahin', 'Murat Yalçın', 'Fatma Güneş', 'Ali Rıza Tekin', 'Sevgi Aydın', 'Kemal Doğan', 'Nurcan Polat', 'Serkan Uçar']
const contractEnds = [180, 150, 12, 200, -5, 90, 25, 240, 120, 60, 300, 170]
const demo = await db.select().from(listings).where(and(inArray(listings.slug, rows.map((r) => r.slug)), isNull(listings.ownerId))).orderBy(listings.id)
for (const [i, l] of demo.entries()) {
  const [owner] = await db.insert(owners).values({ name: demoOwners[i % demoOwners.length], phone: `0555 000 1${String(i).padStart(2, '0')} 00`, agentId: l.agentId }).returning()
  await db.update(listings).set({
    ownerId: owner.id,
    contractStart: day(contractEnds[i] - 365), contractEnd: day(contractEnds[i]), contractExclusive: i % 3 !== 0,
    deedBlock: String(1200 + i * 37), deedParcel: String(4 + i), deedUnit: l.category === 'arsa' ? '' : String(1 + i), deedStatus: l.category === 'arsa' ? 'Müstakil Tapulu' : 'Kat Mülkiyetli',
    eidsVerified: i !== 6, eidsDate: i !== 6 ? day(contractEnds[i] - 360) : null,
    commissionRate: 2, keyHolder: i % 2 ? 'Ofiste' : 'Mal sahibinde',
  }).where(eq(listings.id, l.id))
}
if (demo.length) console.log(`${demo.length} demo ilana mal sahibi ve yetki bilgisi eklendi`)
await close()
