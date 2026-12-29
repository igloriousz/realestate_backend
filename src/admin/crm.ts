// Faz 3: talepler, gösterim kayıtları, kapanış bilgileri ve raporlar.
import { and, desc, eq, gte, ilike, inArray, isNotNull, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm'
import type { Hono } from 'hono'
import type { Db } from '../db/client'
import { LEAD_STATUSES, leadNotes, leads, listings, showings, users, type Lead, type LeadStatus, type Listing, type User } from '../db/schema'
import type { Env } from '../env'
import { fail, idParam, isDay, isSuper, json, scope, serveDoc, storeDoc, type Body, type C, type Parsed } from './helpers'
import { parseClosing } from './routes'
import { today } from './status'

export const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  yeni: 'Yeni', arandi: 'Arandı', gosterim: 'Gösterim planlandı', teklif: 'Teklif aşamasında', kazanildi: 'Kazanıldı', kaybedildi: 'Kaybedildi',
}
const CLOSED_LEAD: LeadStatus[] = ['kazanildi', 'kaybedildi']
/** Kaybedilen talebin kişisel verisi bu kadar gün sonra silinir. */
export const LEAD_RETENTION_DAYS = 180

/** Danışman yalnızca kendisine atanmış talepleri görür. */
export const leadScope = (u: User): SQL | undefined => (isSuper(u) ? undefined : eq(leads.agentId, u.id))

type Deps = { findListing: (c: C) => Promise<Listing | undefined>; detail: (l: Listing, u: User) => unknown }

export function registerCrm(admin: Hono<Env>, { findListing, detail }: Deps) {
  const findLead = async (c: C, id = idParam(c)) => {
    const [lead] = await c.var.db.select().from(leads).where(and(eq(leads.id, id), leadScope(c.var.user)))
    return lead as Lead | undefined
  }
  /** Portföy, kullanıcının görebildiği bir portföy mü? */
  const listingInScope = async (c: C, id: number) => {
    const [l] = await c.var.db.select({ id: listings.id, agentId: listings.agentId }).from(listings).where(and(eq(listings.id, id), scope(c.var.user)))
    return l
  }

  // ---------- Talepler ----------

  admin.get('/leads', async (c) => {
    const q = c.req.query()
    const status = LEAD_STATUSES.find((s) => s === q.status)
    const like = q.q?.trim() && `%${q.q.trim().slice(0, 60).replace(/[\\%_]/g, '\\$&')}%`
    const agent = isSuper(c.var.user) && Number(q.agent) > 0 ? Number(q.agent) : undefined
    const items = await c.var.db
      .select({
        id: leads.id, name: leads.name, phone: leads.phone, status: leads.status, source: leads.source, nextActionAt: leads.nextActionAt,
        createdAt: leads.createdAt, updatedAt: leads.updatedAt, listingId: leads.listingId, listingTitle: listings.title, agentId: leads.agentId, agentName: users.name,
      })
      .from(leads)
      .leftJoin(listings, eq(leads.listingId, listings.id))
      .leftJoin(users, eq(leads.agentId, users.id))
      .where(and(leadScope(c.var.user), status ? eq(leads.status, status) : undefined, agent ? eq(leads.agentId, agent) : undefined, like ? or(ilike(leads.name, like), ilike(leads.phone, like)) : undefined))
      .orderBy(desc(leads.updatedAt))
      .limit(400)
    return c.json({ items })
  })

  admin.get('/leads/:id', async (c) => {
    const lead = await findLead(c)
    if (!lead) return fail(c, 404, 'Talep bulunamadı.')
    const db = c.var.db
    const [listingRows, agentRows, notes, shown] = await Promise.all([
      lead.listingId ? db.select({ id: listings.id, title: listings.title, slug: listings.slug, status: listings.status }).from(listings).where(eq(listings.id, lead.listingId)) : [],
      lead.agentId ? db.select({ name: users.name }).from(users).where(eq(users.id, lead.agentId)) : [],
      db.select({ id: leadNotes.id, type: leadNotes.type, text: leadNotes.text, createdAt: leadNotes.createdAt, userName: users.name }).from(leadNotes).leftJoin(users, eq(leadNotes.userId, users.id)).where(eq(leadNotes.leadId, lead.id)).orderBy(desc(leadNotes.createdAt), desc(leadNotes.id)).limit(200),
      showingRows(db, eq(showings.leadId, lead.id)),
    ])
    return c.json({ lead, listing: listingRows[0] ?? null, agentName: agentRows[0]?.name ?? null, notes, showings: shown })
  })

  const parseLead = (b: Body): Parsed<{ name: string; phone: string; nextActionAt: string | null }> => {
    const name = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
    const phone = String(b.phone ?? '').trim().slice(0, 30)
    if (name.length < 2) return { error: 'Ad soyad en az 2 karakter olmalı.' }
    if (phone.replace(/\D/g, '').length < 10) return { error: 'Geçerli bir telefon numarası yazın.' }
    return { data: { name, phone, nextActionAt: isDay(b.nextActionAt) ? b.nextActionAt : null } }
  }

  /** Telefonla ya da ofise gelen müşteri için elle talep. */
  admin.post('/leads', async (c) => {
    const me = c.var.user
    const body = await json(c)
    const parsed = parseLead(body)
    if ('error' in parsed) return fail(c, 400, parsed.error)
    const listingId = Number(body.listingId) > 0 ? Number(body.listingId) : null
    if (listingId && !(await listingInScope(c, listingId))) return fail(c, 400, 'Seçilen portföy bulunamadı.')
    const [lead] = await c.var.db.insert(leads).values({ ...parsed.data, listingId, agentId: me.id, source: 'elle' }).returning()
    const note = String(body.note ?? '').trim().slice(0, 2000)
    if (note) await c.var.db.insert(leadNotes).values({ leadId: lead.id, userId: me.id, text: note })
    return c.json({ lead }, 201)
  })

  admin.put('/leads/:id', async (c) => {
    const me = c.var.user
    const lead = await findLead(c)
    if (!lead) return fail(c, 404, 'Talep bulunamadı.')
    const body = await json(c)
    const parsed = parseLead(body)
    if ('error' in parsed) return fail(c, 400, parsed.error)
    const set: Partial<Lead> = { ...parsed.data, updatedAt: new Date() }
    const listingId = Number(body.listingId) > 0 ? Number(body.listingId) : null
    if (listingId !== lead.listingId) {
      if (listingId && !(await listingInScope(c, listingId))) return fail(c, 400, 'Seçilen portföy bulunamadı.')
      set.listingId = listingId
    }
    // Başka danışmana atama yalnızca süper yöneticide.
    const agentId = Number(body.agentId)
    if (isSuper(me) && agentId > 0 && agentId !== lead.agentId) {
      const [target] = await c.var.db.select({ name: users.name }).from(users).where(and(eq(users.id, agentId), eq(users.active, true)))
      if (!target) return fail(c, 400, 'Seçilen danışman bulunamadı.')
      set.agentId = agentId
      await c.var.db.insert(leadNotes).values({ leadId: lead.id, userId: me.id, type: 'asama', text: `Talep ${target.name} adlı danışmana atandı` })
    }
    const [updated] = await c.var.db.update(leads).set(set).where(eq(leads.id, lead.id)).returning()
    return c.json({ lead: updated })
  })

  admin.post('/leads/:id/status', async (c) => {
    const lead = await findLead(c)
    if (!lead) return fail(c, 404, 'Talep bulunamadı.')
    const body = await json(c)
    const to = LEAD_STATUSES.find((s) => s === body.to)
    const note = String(body.note ?? '').trim().slice(0, 500)
    if (!to || to === lead.status) return fail(c, 400, 'Geçersiz aşama.')
    if (to === 'kaybedildi' && note.length < 3) return fail(c, 400, 'Kaybedilme sebebini yazın.')
    const [updated] = await c.var.db
      .update(leads)
      .set({ status: to, updatedAt: new Date(), lostReason: to === 'kaybedildi' ? note : '', ...(CLOSED_LEAD.includes(to) ? { nextActionAt: null } : {}) })
      .where(eq(leads.id, lead.id))
      .returning()
    await c.var.db.insert(leadNotes).values({ leadId: lead.id, userId: c.var.user.id, type: 'asama', text: `${LEAD_STATUS_LABEL[lead.status]} → ${LEAD_STATUS_LABEL[to]}${note ? `: ${note}` : ''}` })
    return c.json({ lead: updated })
  })

  admin.post('/leads/:id/notes', async (c) => {
    const lead = await findLead(c)
    if (!lead) return fail(c, 404, 'Talep bulunamadı.')
    const text = String((await json(c)).text ?? '').trim().slice(0, 2000)
    if (text.length < 2) return fail(c, 400, 'Not boş olamaz.')
    await c.var.db.insert(leadNotes).values({ leadId: lead.id, userId: c.var.user.id, text })
    await c.var.db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, lead.id))
    return c.json({ ok: true }, 201)
  })

  // ---------- Gösterim kayıtları ----------

  const showingRows = (db: Db, where: SQL | undefined) =>
    db
      .select({
        id: showings.id, listingId: showings.listingId, listingTitle: listings.title, leadId: showings.leadId, customerName: showings.customerName,
        shownAt: showings.shownAt, result: showings.result, hasDoc: sql<boolean>`${showings.doc} is not null`, agentName: users.name,
      })
      .from(showings)
      .innerJoin(listings, eq(showings.listingId, listings.id))
      .leftJoin(users, eq(showings.agentId, users.id))
      .where(where)
      .orderBy(desc(showings.shownAt))
      .limit(200)

  /** Gösterim, kullanıcının görebildiği bir portföye ait mi? */
  const findShowing = async (c: C) => {
    const [row] = await c.var.db
      .select({ showing: showings })
      .from(showings)
      .innerJoin(listings, eq(showings.listingId, listings.id))
      .where(and(eq(showings.id, idParam(c)), scope(c.var.user)))
    return row?.showing
  }

  admin.get('/listings/:id/showings', async (c) => {
    const l = await findListing(c)
    if (!l) return fail(c, 404, 'Portföy bulunamadı.')
    return c.json({ items: await showingRows(c.var.db, eq(showings.listingId, l.id)) })
  })

  admin.post('/showings', async (c) => {
    const me = c.var.user
    const body = await json(c)
    const listing = await listingInScope(c, Number(body.listingId))
    if (!listing) return fail(c, 400, 'Portföy seçin.')
    const leadId = Number(body.leadId) > 0 ? Number(body.leadId) : null
    const lead = leadId ? await findLead(c, leadId) : undefined
    if (leadId && !lead) return fail(c, 400, 'Talep bulunamadı.')
    const customerName = String(body.customerName ?? lead?.name ?? '').trim().slice(0, 80)
    const shownAt = new Date(String(body.shownAt ?? ''))
    if (customerName.length < 2) return fail(c, 400, 'Müşteri adını yazın.')
    if (Number.isNaN(+shownAt)) return fail(c, 400, 'Gösterim tarihini ve saatini seçin.')
    const [showing] = await c.var.db
      .insert(showings)
      .values({ listingId: listing.id, leadId, agentId: me.id, customerName, shownAt, result: String(body.result ?? '').trim().slice(0, 1000) })
      .returning()
    if (lead) {
      await c.var.db.insert(leadNotes).values({ leadId: lead.id, userId: me.id, type: 'asama', text: `Gösterim kaydedildi (${shownAt.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' })})` })
      await c.var.db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, lead.id))
    }
    return c.json({ showing }, 201)
  })

  admin.delete('/showings/:id', async (c) => {
    const s = await findShowing(c)
    if (!s) return fail(c, 404, 'Gösterim kaydı bulunamadı.')
    await c.var.db.delete(showings).where(eq(showings.id, s.id))
    if (s.doc) await c.env.MEDIA.delete(s.doc)
    return c.json({ ok: true })
  })

  /** İmzalı yer gösterme belgesi. */
  admin.post('/showings/:id/doc', async (c) => {
    const s = await findShowing(c)
    if (!s) return fail(c, 404, 'Gösterim kaydı bulunamadı.')
    const stored = await storeDoc(c, `showings/${s.id}`)
    if ('error' in stored) return fail(c, 400, stored.error)
    if (s.doc) await c.env.MEDIA.delete(s.doc)
    await c.var.db.update(showings).set({ doc: stored.key }).where(eq(showings.id, s.id))
    return c.json({ ok: true }, 201)
  })

  admin.get('/showings/:id/doc', async (c) => {
    const s = await findShowing(c)
    return serveDoc(c, s?.doc, `yer-gosterme-${s?.id}`)
  })

  // ---------- Kapanış ----------

  /** Kapanmış portföyün kapanış bilgilerini düzeltme. */
  admin.put('/listings/:id/closing', async (c) => {
    const l = await findListing(c)
    if (!l) return fail(c, 404, 'Portföy bulunamadı.')
    if (l.status !== 'satildi' && l.status !== 'kiralandi') return fail(c, 409, 'Kapanış bilgisi yalnızca satılan ya da kiralanan portföyde düzenlenir.')
    const parsed = parseClosing(await json(c))
    if ('error' in parsed) return fail(c, 400, parsed.error)
    const [listing] = await c.var.db.update(listings).set(parsed.data).where(eq(listings.id, l.id)).returning()
    return c.json(detail(listing, c.var.user))
  })

  /** Alım satıma aracılık / kira sözleşmesi taraması. */
  admin.post('/listings/:id/closing-doc', async (c) => {
    const l = await findListing(c)
    if (!l) return fail(c, 404, 'Portföy bulunamadı.')
    const stored = await storeDoc(c, `closings/${l.id}`)
    if ('error' in stored) return fail(c, 400, stored.error)
    if (l.closeDoc) await c.env.MEDIA.delete(l.closeDoc)
    await c.var.db.update(listings).set({ closeDoc: stored.key }).where(eq(listings.id, l.id))
    return c.json({ ok: true }, 201)
  })

  admin.get('/listings/:id/closing-doc', async (c) => {
    const l = await findListing(c)
    return serveDoc(c, l?.closeDoc, `kapanis-sozlesmesi-NL-${1000 + (l?.id ?? 0)}`)
  })

  // ---------- Talep hatırlatmaları ----------

  admin.get('/lead-reminders', async (c) => {
    const open = notInArray(leads.status, CLOSED_LEAD)
    const pick = (where: SQL | undefined) =>
      c.var.db
        .select({ id: leads.id, name: leads.name, status: leads.status, nextActionAt: leads.nextActionAt, createdAt: leads.createdAt, listingTitle: listings.title, agentName: users.name })
        .from(leads)
        .leftJoin(listings, eq(leads.listingId, listings.id))
        .leftJoin(users, eq(leads.agentId, users.id))
        .where(and(leadScope(c.var.user), where))
        .orderBy(leads.createdAt)
        .limit(50)
    const [unanswered, due] = await Promise.all([
      pick(and(eq(leads.status, 'yeni'), lt(leads.createdAt, new Date(Date.now() - 86_400_000)))),
      pick(and(open, isNotNull(leads.nextActionAt), lte(leads.nextActionAt, today()))),
    ])
    return c.json({ unanswered, due })
  })

  // ---------- Raporlar ----------

  /** Danışman bazında özet. `days` verilirse kapanış ve talepler o döneme göre sayılır; aktif portföy her zaman bugünkü durumdur. */
  admin.get('/reports', async (c) => {
    const db = c.var.db
    const me = c.var.user
    const days = [30, 90, 365].find((d) => d === Number(c.req.query('days')))
    const since = days ? new Date(Date.now() - days * 86_400_000) : null
    const closed = inArray(listings.status, ['satildi', 'kiralandi'])

    const [staff, active, closings, leadRows, showingRowsCount] = await Promise.all([
      db.select({ id: users.id, name: users.name, active: users.active }).from(users).where(isSuper(me) ? undefined : eq(users.id, me.id)).orderBy(users.name),
      db
        .select({ agentId: listings.agentId, live: sql<number>`count(*) filter (where ${listings.status} in ('yayinda', 'opsiyonlu'))::int`, pending: sql<number>`count(*) filter (where ${listings.status} in ('taslak', 'onay_bekliyor'))::int` })
        .from(listings)
        .where(scope(me))
        .groupBy(listings.agentId),
      db
        .select({
          agentId: listings.agentId,
          sold: sql<number>`count(*) filter (where ${listings.status} = 'satildi')::int`,
          rented: sql<number>`count(*) filter (where ${listings.status} = 'kiralandi')::int`,
          volume: sql<number>`coalesce(sum(${listings.closePrice}) filter (where ${listings.status} = 'satildi'), 0)::float8`,
          commission: sql<number>`coalesce(sum(${listings.closeCommission}), 0)::float8`,
          // İlk yayından kapanışa geçen ortalama gün
          avgDays: sql<number | null>`round(avg(extract(epoch from (${listings.closedAt} - ${listings.publishedAt})) / 86400) filter (where ${listings.publishedAt} is not null))::int`,
        })
        .from(listings)
        .where(and(scope(me), closed, since ? gte(listings.closedAt, since) : undefined))
        .groupBy(listings.agentId),
      db
        .select({ agentId: leads.agentId, total: sql<number>`count(*)::int`, won: sql<number>`count(*) filter (where ${leads.status} = 'kazanildi')::int`, lost: sql<number>`count(*) filter (where ${leads.status} = 'kaybedildi')::int` })
        .from(leads)
        .where(and(leadScope(me), since ? gte(leads.createdAt, since) : undefined))
        .groupBy(leads.agentId),
      db
        .select({ agentId: showings.agentId, n: sql<number>`count(*)::int` })
        .from(showings)
        .where(and(isSuper(me) ? undefined : eq(showings.agentId, me.id), since ? gte(showings.shownAt, since) : undefined))
        .groupBy(showings.agentId),
    ])

    const rows = staff
      .map((u) => {
        const a = active.find((r) => r.agentId === u.id)
        const cl = closings.find((r) => r.agentId === u.id)
        const ld = leadRows.find((r) => r.agentId === u.id)
        return {
          id: u.id, name: u.name, active: u.active,
          live: a?.live ?? 0, pending: a?.pending ?? 0,
          sold: cl?.sold ?? 0, rented: cl?.rented ?? 0, volume: cl?.volume ?? 0, commission: cl?.commission ?? 0, avgDays: cl?.avgDays ?? null,
          leads: ld?.total ?? 0, won: ld?.won ?? 0, lost: ld?.lost ?? 0,
          showings: showingRowsCount.find((r) => r.agentId === u.id)?.n ?? 0,
        }
      })
      // Pasif personel yalnızca rakamı varsa listelenir.
      .filter((r) => r.active || r.live + r.pending + r.sold + r.rented + r.leads + r.showings > 0)
    return c.json({ days: days ?? null, rows })
  })
}

/** Kaybedilen taleplerin kişisel verisini saklama süresi dolunca siler (günlük zamanlanmış iş). Kayıt, raporlar için adsız kalır. */
export async function purgeOldLeads(db: Db) {
  const cutoff = new Date(Date.now() - LEAD_RETENTION_DAYS * 86_400_000)
  const old = await db
    .update(leads)
    .set({ name: 'Silindi', phone: '', lostReason: '' })
    .where(and(eq(leads.status, 'kaybedildi'), lt(leads.updatedAt, cutoff), sql`${leads.phone} <> ''`))
    .returning({ id: leads.id })
  if (old.length) await db.delete(leadNotes).where(inArray(leadNotes.leadId, old.map((l) => l.id)))
  return old.length
}
