// Harita bağlantısından (Google Maps, Apple Maps, OpenStreetMap, Yandex) enlem/boylam çıkarır.

type Coords = { lat: number; lng: number }

/** Sunucunun açmasına izin verilen adresler: yalnızca bilinen harita servisleri (başka adrese istek atılmaz). */
const MAP_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|g\.co|(www\.|maps\.)?google\.[a-z.]{2,6}|maps\.apple(\.com)?|(www\.)?openstreetmap\.org|osm\.org|(www\.)?yandex\.[a-z.]{2,6})$/i
const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`

const valid = (lat: number, lng: number): Coords | null =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat: round(lat), lng: round(lng) } : null
const round = (n: number) => Math.round(n * 1e6) / 1e6

/** Bağlantı ya da "41.0082, 28.9784" gibi düz metinden koordinat. Bulamazsa null. */
export function parseCoords(input: string): Coords | null {
  const text = decodeURIComponent(input.trim().replace(/\+/g, ' ')).slice(0, 2000)
  const pair = (re: RegExp, swap = false) => {
    const m = text.match(re)
    return m ? (swap ? valid(Number(m[2]), Number(m[1])) : valid(Number(m[1]), Number(m[2]))) : null
  }
  const yandex = /yandex\./i.test(text)
  return (
    // Google: iğnenin tam yeri (!3d…!4d…) görünümün merkezinden (@…) daha doğrudur.
    pair(new RegExp(`!3d${NUM}!4d${NUM}`)) ??
    // OpenStreetMap
    pair(new RegExp(`[?&]mlat=${NUM}&mlon=${NUM}`)) ??
    pair(new RegExp(`#map=\\d+(?:\\.\\d+)?/${NUM}/${NUM}`)) ??
    // Yandex boylamı önce yazar.
    (yandex ? pair(new RegExp(`[?&](?:pt|ll)=${NUM},${NUM}`), true) : null) ??
    // Google / Apple: q=, query=, ll=, sll=, destination=, daddr=, center=, coordinate=, loc:
    pair(new RegExp(`[?&](?:q|query|ll|sll|destination|daddr|center|coordinate)=(?:loc:)?${NUM},\\s*${NUM}`)) ??
    pair(new RegExp(`@${NUM},${NUM}`)) ??
    pair(new RegExp(`/(?:place|search|dir)/${NUM},\\s*${NUM}`)) ??
    // Düz metin: "41.0082, 28.9784"
    pair(new RegExp(`^${NUM}\\s*[,;\\s]\\s*${NUM}$`))
  )
}

/**
 * Koordinat bağlantının içinde değilse (maps.app.goo.gl gibi kısa bağlantılar) yönlendirmeleri izler.
 * Her adımda adres izinli harita servislerinden biri olmalı; yanıt gövdesi okunmaz.
 */
export async function resolveCoords(input: string): Promise<Coords | { error: string }> {
  const direct = parseCoords(input)
  if (direct) return direct
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return { error: 'Bu bir harita bağlantısı ya da koordinat gibi görünmüyor.' }
  }
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || !MAP_HOSTS.test(url.hostname)) return { error: 'Yalnızca Google Maps, Apple Maps, OpenStreetMap ve Yandex bağlantıları desteklenir.' }
    let res: Response
    try {
      res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; harita-baglantisi-cozucu)', 'Accept-Language': 'tr' }, signal: AbortSignal.timeout(6000) })
    } catch {
      return { error: 'Bağlantı açılamadı. Haritada "Paylaş" yerine adres çubuğundaki uzun bağlantıyı deneyin.' }
    }
    const location = res.headers.get('location')
    await res.body?.cancel()
    if (!location) break
    const found = parseCoords(location)
    if (found) return found
    try {
      url = new URL(location, url)
    } catch {
      break
    }
  }
  return { error: 'Bağlantıda koordinat bulunamadı. Haritada noktaya uzun basıp çıkan koordinatı ya da adres çubuğundaki bağlantıyı yapıştırın.' }
}
