import type { Db } from '../db/client'
import { settings } from '../db/schema'
import { parseCoords } from './geo'
import { normalizePhone } from './helpers'

/** Ofis ayarları ve varsayılanları. Yalnızca bu anahtarlar kaydedilir. */
export const SETTING_DEFAULTS = {
  // --- Marka: her işletme kendi adını, logosunu ve rengini Ayarlar'dan girer; kodda işletmeye özel bir şey yoktur. ---
  /** Sitede ve panelde görünen kısa ad (ör. "NewLife Emlak"). */
  siteName: 'Emlak Ofisi',
  /** Açık zeminde kullanılan logo; boşsa ad yazıyla gösterilir. Yüklenen dosyanın /media yolu ya da hazır bir dosya yolu. */
  logo: '',
  /** Koyu zeminde (ana sayfa görseli, alt bilgi, panel menüsü) kullanılan logo; boşsa `logo` kullanılır. */
  logoLight: '',
  /** Tarayıcı sekmesi simgesi. */
  favicon: '',
  /** Ana sayfanın büyük görseli; boşsa hazır görsel. */
  heroImage: '',
  /** Vurgu rengi (#rrggbb): düğmeler, çizgiler, rozetler. */
  brandColor: '#e30a0a',
  /** Portföy numarasının öneki: NL → NL-1001. */
  listingPrefix: 'PF',
  companyTitle: 'Emlak Ofisi',
  licenseNo: '', // taşınmaz ticareti yetki belgesi numarası; her ilanda gösterilmesi zorunlu
  phone: '',
  email: '',
  address: '',
  defaultCommission: '2',
  /** Fotoğrafın ortasına basılan yazı. `|` satır ayırır: "newlifeemlak.com|NEWLIFE GAYRIMENKUL". */
  watermarkText: 'Emlak Ofisi',
  watermarkOpacity: '40', // yüzde
  /** Google Search Console'un verdiği doğrulama kodu (meta etiketinin content değeri). */
  googleVerification: '',
  /** Ofisin haritadaki yeri, "enlem,boylam". Ayarlarda harita bağlantısı da yapıştırılabilir. */
  mapLocation: '',
  /** Google etiketi: Tag Manager kapsayıcısı (GTM-…) ya da Analytics ölçüm kimliği (G-…). Boşsa sitede izleme kodu çalışmaz. */
  tagId: '',
}
export type Settings = typeof SETTING_DEFAULTS
/** Sitede herkese açık olanlar. */
/** Yalnızca yükleme ucuyla değişen alanlar; ayar formu bunlara dokunmaz. */
export const ASSET_KEYS = ['logo', 'logoLight', 'favicon', 'heroImage'] as const
export type AssetKey = (typeof ASSET_KEYS)[number]
const PUBLIC_KEYS = ['siteName', 'logo', 'logoLight', 'favicon', 'heroImage', 'brandColor', 'listingPrefix', 'companyTitle', 'licenseNo', 'phone', 'email', 'address', 'googleVerification', 'mapLocation', 'tagId'] as const

export async function getSettings(db: Db): Promise<Settings> {
  const rows = await db.select().from(settings)
  const out = { ...SETTING_DEFAULTS }
  for (const r of rows) if (r.key in out) out[r.key as keyof Settings] = r.value
  return out
}

export const publicSettings = (s: Settings) => Object.fromEntries(PUBLIC_KEYS.map((k) => [k, s[k]])) as Pick<Settings, (typeof PUBLIC_KEYS)[number]>

export function parseSettings(b: Record<string, unknown>, current: Settings): { data: Settings } | { error: string } {
  const text = (k: keyof Settings, max: number) => String(b[k] ?? '').trim().slice(0, max)
  const rawMap = text('mapLocation', 600)
  const coords = rawMap ? parseCoords(rawMap) : null
  if (text('tagId', 2000) && !/\b(GTM-[A-Z0-9]{4,12}|G-[A-Z0-9]{6,14})\b/.test(text('tagId', 2000))) return { error: 'Google etiketi kimliği okunamadı. GTM-XXXXXXX ya da G-XXXXXXXXXX biçiminde olmalı.' }
  if (rawMap && !coords) return { error: 'Ofis konumu okunamadı. "37.8449, 27.2632" gibi enlem ve boylam ya da içinde koordinat geçen bir harita bağlantısı yapıştırın.' }
  const brandColor = text('brandColor', 9).toLowerCase() || current.brandColor
  if (!/^#[0-9a-f]{6}$/.test(brandColor)) return { error: 'Vurgu rengi #e30a0a gibi altı haneli bir renk kodu olmalı.' }
  const listingPrefix = (text('listingPrefix', 6).toLocaleUpperCase('tr').replace(/[^A-Z0-9]/g, '') || current.listingPrefix).slice(0, 5)
  const data: Settings = {
    siteName: text('siteName', 60) || current.siteName,
    // Görseller yükleme ucuyla değişir; form gönderimi mevcut değerleri korur.
    logo: current.logo, logoLight: current.logoLight, favicon: current.favicon, heroImage: current.heroImage,
    brandColor, listingPrefix,
    companyTitle: text('companyTitle', 120) || current.companyTitle,
    licenseNo: text('licenseNo', 40),
    phone: normalizePhone(text('phone', 30)),
    email: text('email', 120),
    address: text('address', 300),
    defaultCommission: text('defaultCommission', 5).replace(',', '.'),
    watermarkText: text('watermarkText', 80).split('|').map((l) => l.trim()).filter(Boolean).slice(0, 2).join('|') || current.watermarkText,
    watermarkOpacity: text('watermarkOpacity', 3),
    // Yalnızca kodun kendisi; yanlışlıkla tüm <meta> etiketi yapıştırılırsa content değeri ayıklanır.
    googleVerification: (text('googleVerification', 300).match(/content=["']([^"']+)["']/)?.[1] ?? text('googleVerification', 300)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100),
    mapLocation: coords ? `${coords.lat},${coords.lng}` : '',
    // Yalnızca kimlik saklanır; tüm kod parçası yapıştırılırsa içinden ayıklanır.
    tagId: text('tagId', 2000).match(/\b(GTM-[A-Z0-9]{4,12}|G-[A-Z0-9]{6,14})\b/)?.[1] ?? '',
  }
  if (data.phone && !/^\d{10,15}$/.test(data.phone)) return { error: 'Telefon numarası eksik ya da hatalı görünüyor. Örnek: 0530 567 24 73' }
  if (data.email && !/^[^\s@]+@[^\s@]+$/.test(data.email)) return { error: 'E-posta adresi geçersiz.' }
  const rate = Number(data.defaultCommission)
  if (!(rate >= 0 && rate <= 20)) return { error: 'Varsayılan hizmet bedeli 0-20 arası bir yüzde olmalı.' }
  const opacity = Number(data.watermarkOpacity)
  if (!(Number.isInteger(opacity) && opacity >= 10 && opacity <= 80)) return { error: 'Filigran görünürlüğü 10-80 arası olmalı.' }
  return { data }
}
