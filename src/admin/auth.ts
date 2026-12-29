// Şifre özeti ve oturum belirteci. Yalnızca WebCrypto kullanır: hem Workers'ta hem Node'da (komut satırı betikleri) çalışır.

const ITERATIONS = 100_000 // Workers'ın PBKDF2 için izin verdiği üst sınır
export const SESSION_DAYS = 14

const hex = (buf: ArrayBuffer | Uint8Array) => [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('')
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((h) => parseInt(h, 16)))

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}

/** Biçim: pbkdf2$<tur>$<tuz>$<özet> */
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${ITERATIONS}$${hex(salt)}$${await pbkdf2(password, salt, ITERATIONS)}`
}

export async function verifyPassword(password: string, stored: string | null) {
  const [scheme, iterations, salt, expected] = (stored ?? '').split('$')
  if (scheme !== 'pbkdf2' || !expected) return false
  const actual = await pbkdf2(password, unhex(salt), Number(iterations))
  // Sabit zamanlı karşılaştırma
  let diff = actual.length ^ expected.length
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i % expected.length)
  return diff === 0
}

export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))

/** Çereze konan rastgele oturum belirteci (256 bit). */
export const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)))

export const PASSWORD_MIN = 8
