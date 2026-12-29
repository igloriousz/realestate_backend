import { and, count, eq, gt, inArray, lt } from 'drizzle-orm'
import type { Context } from 'hono'
import type { Db } from './db/client'
import { rateEvents } from './db/schema'
import type { Env } from './env'

/** İstemci IP'sinin özeti (Cloudflare başlığından). IP'nin kendisi veritabanına yazılmaz. */
export async function ipKey(c: Context<Env>) {
  const ip = c.req.header('CF-Connecting-IP') ?? 'yerel'
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`nl-rate:${ip}`))
  return [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** `key` için son `minutes` dakikadaki kayıt sayısı `max`a ulaştıysa true. */
export async function limited(db: Db, key: string, max: number, minutes: number) {
  const [{ n }] = await db.select({ n: count() }).from(rateEvents).where(and(eq(rateEvents.key, key), gt(rateEvents.createdAt, new Date(Date.now() - minutes * 60_000))))
  return n >= max
}

export const record = (db: Db, ...keys: string[]) => db.insert(rateEvents).values(keys.map((key) => ({ key })))
export const clear = (db: Db, ...keys: string[]) => db.delete(rateEvents).where(inArray(rateEvents.key, keys))
/** Bir günden eski kayıtları siler. */
export const sweep = (db: Db) => db.delete(rateEvents).where(lt(rateEvents.createdAt, new Date(Date.now() - 86_400_000)))
