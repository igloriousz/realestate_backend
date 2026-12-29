// Personel hesabı oluşturur ya da şifresini/rolünü günceller. İlk süper yönetici bununla açılır.
// Şifre komut satırına yazılmaz, ortam değişkeninden okunur:
//   USER_PASSWORD='...' npm run user:create -- --email a@b.com --name "Ad Soyad" --role superadmin
import { parseArgs } from 'node:util'
import { eq } from 'drizzle-orm'
import { PASSWORD_MIN, hashPassword } from '../admin/auth'
import { slugify } from '../slug'
import { createDb } from './client'
import { ROLES, users, type Role } from './schema'

const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string', default: 'admin' } } })
const email = values.email?.trim().toLowerCase()
const password = process.env.USER_PASSWORD
const role = ROLES.find((r) => r === values.role)
if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('--email gerekli')
if (!role) throw new Error(`--role şunlardan biri olmalı: ${ROLES.join(', ')}`)
if (!password || password.length < PASSWORD_MIN) throw new Error(`USER_PASSWORD en az ${PASSWORD_MIN} karakter olmalı`)
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL tanımlı değil')

const { db, close } = createDb(process.env.DATABASE_URL)
const passwordHash = await hashPassword(password)
const [existing] = await db.select().from(users).where(eq(users.email, email))
if (existing) {
  await db.update(users).set({ passwordHash, role: role as Role, active: true, ...(values.name ? { name: values.name } : {}) }).where(eq(users.id, existing.id))
  console.log(`Güncellendi: ${email} (${role})`)
} else {
  const name = values.name ?? email.split('@')[0]
  await db.insert(users).values({ email, passwordHash, role: role as Role, name, slug: `${slugify(name)}-${crypto.randomUUID().slice(0, 6)}`, title: role === 'superadmin' ? 'Yönetici' : 'Portföy Sorumlusu' })
  console.log(`Oluşturuldu: ${email} (${role})`)
}
await close()
