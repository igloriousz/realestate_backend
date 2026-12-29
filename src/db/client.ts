import { neon } from '@neondatabase/serverless'
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

/**
 * Canlıda Neon'a HTTP üzerinden bağlanır (Workers için en hızlı yol, bağlantı açık tutmaz).
 * Lokalde (Docker'daki Postgres) normal TCP bağlantısı kullanılır; `close` isteğin sonunda çağrılmalı.
 * Neon HTTP sürücüsü etkileşimli transaction desteklemez: kod tek tek sorgularla yazılmalı.
 */
export function createDb(url: string): { db: Db; close: () => Promise<void> } {
  if (new URL(url).hostname.endsWith('.neon.tech')) {
    return { db: drizzleNeon(neon(url), { schema }), close: async () => {} }
  }
  const client = postgres(url, { max: 1, fetch_types: false, onnotice: () => {} })
  return { db: drizzlePostgres(client, { schema }), close: () => client.end({ timeout: 2 }) }
}
