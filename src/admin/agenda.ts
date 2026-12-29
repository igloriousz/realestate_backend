// Ajanda: ileri tarihli randevular (sunum, tapu, arama) ve hatırlatma süreleri.
import { and, asc, desc, eq, gte, lt, type SQL } from 'drizzle-orm'
import type { Hono } from 'hono'
import { APPOINTMENT_STATUSES, APPOINTMENT_TYPES, appointments, leadNotes, leads, listings, showings, users, type Appointment, type AppointmentStatus, type AppointmentType, type User } from '../db/schema'
import type { Env } from '../env'
import { leadScope } from './crm'
import { fail, idParam, isSuper, json, scope, type Body, type C, type Parsed } from './helpers'

export const APPOINTMENT_TYPE_LABEL: Record<AppointmentType, string> = { sunum: 'Portföy sunumu', tapu: 'Tapu randevusu', arama: 'Arama', toplanti: 'Toplantı', diger: 'Diğer' }
/** İzin verilen hatırlatma süreleri (dakika): tam saatinde, 15 dk, 1 saat, 3 saat, 1 gün, 2 gün önce. */
export const REMIND_OPTIONS = [0, 15, 60, 180, 1440, 2880]

/** Danışman yalnızca kendi ajandasını görür. */
const agendaScope = (u: User): SQL | undefined => (isSuper(u) ? undefined : eq(appointments.agentId, u.id))
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)
const posInt = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null)

export function registerAgenda(admin: Hono<Env>) {
  const find = async (c: C) => {
    const [row] = await c.var.db.select().from(appointments).where(and(eq(appointments.id, idParam(c)), agendaScope(c.var.user)))
    return row as Appointment | undefined
  }

  const rows = (c: C, where: SQL | undefined, newestFirst = false) =>
    c.var.db
      .select({
        id: appointments.id, agentId: appointments.agentId, agentName: users.name, listingId: appointments.listingId, listingTitle: listings.title,
        leadId: appointments.leadId, leadName: leads.name, leadPhone: leads.phone, type: appointments.type, title: appointments.title,
        customerName: appointments.customerName, location: appointments.location, note: appointments.note, startsAt: appointments.startsAt,
        remindMinutes: appointments.remindMinutes, status: appointments.status, showingId: appointments.showingId,
      })
      .from(appointments)
      .innerJoin(users, eq(appointments.agentId, users.id))
      .leftJoin(listings, eq(appointments.listingId, listings.id))
      .leftJoin(leads, eq(appointments.leadId, leads.id))
      .where(and(agendaScope(c.var.user), where))
      .orderBy(newestFirst ? desc(appointments.startsAt) : asc(appointments.startsAt))
      .limit(300)

  /** Gövdeyi doğrular; bağlanan portföy ve talep kullanıcının görebildiği kayıtlar olmalı. */
  async function parse(c: C, body: Body): Promise<Parsed<Omit<typeof appointments.$inferInsert, 'createdBy'>>> {
    const me = c.var.user
    const type = APPOINTMENT_TYPES.includes(body.type as AppointmentType) ? (body.type as AppointmentType) : 'sunum'
    const startsAt = new Date(String(body.startsAt ?? ''))
    if (Number.isNaN(+startsAt)) return { error: 'Tarih ve saati seçin.' }

    let agentId = me.id
    if (isSuper(me) && posInt(body.agentId)) {
      const [agent] = await c.var.db.select({ id: users.id }).from(users).where(and(eq(users.id, posInt(body.agentId)!), eq(users.active, true)))
      if (!agent) return { error: 'Danışman bulunamadı.' }
      agentId = agent.id
    }
    const listingId = posInt(body.listingId)
    let listingTitle = ''
    if (listingId) {
      const [l] = await c.var.db.select({ title: listings.title }).from(listings).where(and(eq(listings.id, listingId), scope(me)))
      if (!l) return { error: 'Portföy bulunamadı.' }
      listingTitle = l.title
    }
    const leadId = posInt(body.leadId)
    let leadName = ''
    if (leadId) {
      const [lead] = await c.var.db.select({ name: leads.name }).from(leads).where(and(eq(leads.id, leadId), leadScope(me)))
      if (!lead) return { error: 'Talep bulunamadı.' }
      leadName = lead.name
    }
    const customerName = text(body.customerName, 80) || leadName
    const title = text(body.title, 120) || [APPOINTMENT_TYPE_LABEL[type], listingTitle || customerName].filter(Boolean).join(': ')
    const remind = Array.isArray(body.remindMinutes) ? body.remindMinutes.map(Number) : [1440, 60]
    const remindMinutes = [...new Set(remind.filter((m) => REMIND_OPTIONS.includes(m)))].sort((a, b) => b - a)
    return { data: { agentId, listingId, leadId, type, title, customerName, location: text(body.location, 200), note: text(body.note, 1000), startsAt, remindMinutes } }
  }

  // ?from=&to= ISO tarih; ?status=planli|yapildi|iptal; ?agent= (yalnızca süper yönetici için anlamlı)
  admin.get('/appointments', async (c) => {
    const q = c.req.query()
    const from = q.from ? new Date(q.from) : null
    const to = q.to ? new Date(q.to) : null
    const status = APPOINTMENT_STATUSES.includes(q.status as AppointmentStatus) ? (q.status as AppointmentStatus) : null
    const agent = posInt(q.agent)
    const items = await rows(
      c,
      and(
        from && !Number.isNaN(+from) ? gte(appointments.startsAt, from) : undefined,
        to && !Number.isNaN(+to) ? lt(appointments.startsAt, to) : undefined,
        status ? eq(appointments.status, status) : undefined,
        agent ? eq(appointments.agentId, agent) : undefined,
      ),
      q.order === 'desc',
    )
    return c.json({ items })
  })

  admin.get('/appointments/:id', async (c) => {
    const [item] = await rows(c, eq(appointments.id, idParam(c)))
    return item ? c.json({ item }) : fail(c, 404, 'Randevu bulunamadı.')
  })

  admin.post('/appointments', async (c) => {
    const parsed = await parse(c, await json(c))
    if ('error' in parsed) return fail(c, 400, parsed.error)
    const [item] = await c.var.db.insert(appointments).values({ ...parsed.data, createdBy: c.var.user.id }).returning()
    return c.json({ item }, 201)
  })

  admin.put('/appointments/:id', async (c) => {
    const old = await find(c)
    if (!old) return fail(c, 404, 'Randevu bulunamadı.')
    const parsed = await parse(c, await json(c))
    if ('error' in parsed) return fail(c, 400, parsed.error)
    const [item] = await c.var.db.update(appointments).set({ ...parsed.data, updatedAt: new Date() }).where(eq(appointments.id, old.id)).returning()
    return c.json({ item })
  })

  // "Yapıldı" denen portföy sunumu, gösterim kaydına dönüşür (bir kez).
  admin.post('/appointments/:id/status', async (c) => {
    const me = c.var.user
    const a = await find(c)
    if (!a) return fail(c, 404, 'Randevu bulunamadı.')
    const body = await json(c)
    if (!APPOINTMENT_STATUSES.includes(body.status as AppointmentStatus)) return fail(c, 400, 'Geçersiz durum.')
    const status = body.status as AppointmentStatus
    let showingId = a.showingId
    if (status === 'yapildi' && a.type === 'sunum' && a.listingId && !showingId && a.customerName.length >= 2) {
      const [l] = await c.var.db.select({ id: listings.id }).from(listings).where(and(eq(listings.id, a.listingId), scope(me)))
      if (l) {
        const [s] = await c.var.db
          .insert(showings)
          .values({ listingId: l.id, leadId: a.leadId, agentId: a.agentId, customerName: a.customerName, shownAt: a.startsAt, result: text(body.result, 1000) })
          .returning({ id: showings.id })
        showingId = s.id
        if (a.leadId) {
          await c.var.db.insert(leadNotes).values({ leadId: a.leadId, userId: me.id, type: 'asama', text: `Gösterim kaydedildi (${a.startsAt.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' })})` })
          await c.var.db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, a.leadId))
        }
      }
    }
    const [item] = await c.var.db.update(appointments).set({ status, showingId, updatedAt: new Date() }).where(eq(appointments.id, a.id)).returning()
    return c.json({ item, showingCreated: showingId !== a.showingId })
  })

  admin.delete('/appointments/:id', async (c) => {
    const a = await find(c)
    if (!a) return fail(c, 404, 'Randevu bulunamadı.')
    await c.var.db.delete(appointments).where(eq(appointments.id, a.id))
    return c.json({ ok: true })
  })
}
