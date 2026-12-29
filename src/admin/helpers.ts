import { eq, type SQL } from 'drizzle-orm'
import type { Context } from 'hono'
import { listings, type User } from '../db/schema'
import type { Env } from '../env'

export type C = Context<Env>
export type Body = Record<string, unknown>
/** Form doğrulama sonucu: temiz veri ya da kullanıcıya gösterilecek hata. */
export type Parsed<T> = { data: T } | { error: string }

export const fail = (c: C, status: 400 | 401 | 403 | 404 | 409 | 429, error: string) => c.json({ error }, status)
export const json = (c: C) => c.req.json<Body>().catch(() => ({}) as Body)
export const isSuper = (u: User) => u.role === 'superadmin'
/** Danışman yalnızca kendi portföylerini görür; süper yöneticide kısıt yok. */
export const scope = (u: User): SQL | undefined => (isSuper(u) ? undefined : eq(listings.agentId, u.id))
export const idParam = (c: C, name = 'id') => {
  const n = Number(c.req.param(name))
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}
export const superOnly = async (c: C, next: () => Promise<void>) => {
  if (!isSuper(c.var.user)) return fail(c, 403, 'Bu işlem için yönetici yetkisi gerekli.')
  await next()
}
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// --- Herkese kapalı belgeler (sözleşme, yer gösterme belgesi): yalnızca oturumla ve yetki kontrolünden sonra sunulur ---

const DOC_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** Formdaki `file` alanını `private/<folder>/` altına koyar; anahtarı ya da hata mesajını döner. */
export async function storeDoc(c: C, folder: string): Promise<{ key: string } | { error: string }> {
  const file = (await c.req.formData()).get('file')
  if (!(file instanceof File) || !DOC_TYPES[file.type]) return { error: 'PDF, JPG, PNG ya da WebP yükleyin.' }
  if (file.size === 0 || file.size > 15_000_000) return { error: 'Belge en fazla 15 MB olabilir.' }
  const key = `private/${folder}/${crypto.randomUUID().slice(0, 12)}.${DOC_TYPES[file.type]}`
  await c.env.MEDIA.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  return { key }
}

export async function serveDoc(c: C, key: string | null | undefined, filename: string) {
  const object = key ? await c.env.MEDIA.get(key) : null
  if (!key || !object) return fail(c, 404, 'Belge bulunamadı.')
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
      'Content-Disposition': `inline; filename="${filename}.${key.split('.').pop()}"`,
      'Cache-Control': 'no-store',
      // Yüklenen belge tarayıcıda betik çalıştıramasın, türü tahmin edilmesin.
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:",
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/** Türkiye cep/sabit numarasını ülke kodlu rakamlara çevirir: "0530 567 24 73", "530 567 24 73", "+90 530…" → 905305672473. */
export function normalizePhone(v: unknown) {
  let d = String(v ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = `9${d}`
  else if (d.length === 10) d = `90${d}`
  return d
}
