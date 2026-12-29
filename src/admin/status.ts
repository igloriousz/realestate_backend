import type { Listing, Role, Status } from '../db/schema'

const A: Role[] = ['admin', 'superadmin']
const S: Role[] = ['superadmin']

/** Hangi aşamadan hangisine, kim geçirebilir. Danışmanın ilanı süper yönetici onayıyla yayına girer. */
const TRANSITIONS: Record<Status, Partial<Record<Status, Role[]>>> = {
  taslak: { onay_bekliyor: A, yayinda: S, arsiv: S },
  onay_bekliyor: { yayinda: S, taslak: A },
  yayinda: { opsiyonlu: A, satildi: A, kiralandi: A, pasif: A, arsiv: S },
  opsiyonlu: { yayinda: A, satildi: A, kiralandi: A, pasif: A, arsiv: S },
  satildi: { yayinda: S, arsiv: S },
  kiralandi: { yayinda: S, arsiv: S },
  pasif: { onay_bekliyor: A, yayinda: S, taslak: A, arsiv: S },
  arsiv: { taslak: S },
}

export const STATUS_LABEL: Record<Status, string> = {
  taslak: 'Taslak',
  onay_bekliyor: 'Onay bekliyor',
  yayinda: 'Yayında',
  opsiyonlu: 'Opsiyonlu',
  satildi: 'Satıldı',
  kiralandi: 'Kiralandı',
  pasif: 'Pasif',
  arsiv: 'Arşiv',
}

/** Sitede görünmeye giden geçişler; kontrol listesi tamam olmalı. */
const NEEDS_CHECKLIST: Status[] = ['onay_bekliyor', 'yayinda']
const LIVE: Status[] = ['yayinda', 'opsiyonlu']
/** Sebep yazılması zorunlu geçişler. */
const NEEDS_NOTE: Status[] = ['pasif', 'arsiv']
export const MIN_PHOTOS = 5

/** Bugünün tarihi (Türkiye saatiyle), YYYY-AA-GG. */
export const today = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10)

const contractLabel = (l: Listing) =>
  !l.contractEnd ? 'Yetkilendirme sözleşmesi (bitiş tarihi)' : l.contractEnd < today() ? 'Yetkilendirme sözleşmesi (süresi dolmuş)' : 'Yetkilendirme sözleşmesi'

export function checklist(l: Listing) {
  const photos = (l.image ? 1 : 0) + l.images.length
  return [
    { key: 'title', label: 'Başlık (en az 10 karakter)', ok: l.title.trim().length >= 10 },
    { key: 'price', label: 'Fiyat', ok: l.price > 0 },
    { key: 'location', label: 'İl ve ilçe', ok: !!l.city && !!l.district },
    { key: 'area', label: 'Metrekare', ok: l.areaM2 > 0 },
    { key: 'description', label: 'Açıklama (en az 50 karakter)', ok: l.description.trim().length >= 50 },
    { key: 'photos', label: `En az ${MIN_PHOTOS} fotoğraf (şu an ${photos})`, ok: photos >= MIN_PHOTOS },
    { key: 'agent', label: 'Portföy sorumlusu', ok: l.agentId !== null },
    { key: 'owner', label: 'Mal sahibi', ok: l.ownerId !== null },
    { key: 'contract', label: contractLabel(l), ok: !!l.contractEnd && l.contractEnd >= today() },
    { key: 'deed', label: 'Tapu bilgisi (taşınmaz no ya da ada ve parsel)', ok: !!l.propertyNo || (!!l.deedBlock && !!l.deedParcel) },
    { key: 'eids', label: 'EİDS yetkisi alındı', ok: l.eidsVerified },
  ]
}

/** Bu kullanıcının bu portföy için yapabileceği geçişler. `blocked` doluysa buton kapalı gösterilir. */
export function allowedTransitions(l: Listing, role: Role) {
  const incomplete = checklist(l).some((c) => !c.ok)
  return (Object.entries(TRANSITIONS[l.status]) as [Status, Role[]][])
    .filter(([to, roles]) => roles.includes(role))
    // Satılık "satıldı", kiralık "kiralandı" olur.
    .filter(([to]) => !(to === 'satildi' && l.listingType !== 'satilik') && !(to === 'kiralandi' && l.listingType === 'satilik'))
    .map(([to]) => ({
      to,
      label: transitionLabel(l.status, to, role),
      needsNote: NEEDS_NOTE.includes(to) || (l.status === 'onay_bekliyor' && to === 'taslak' && role === 'superadmin'),
      // Zaten sitede olan ilan (opsiyonun kaldırılması) yeniden kontrol edilmez.
      blocked: NEEDS_CHECKLIST.includes(to) && !LIVE.includes(l.status) && incomplete ? 'Önce yayın kontrol listesindeki eksikleri tamamlayın.' : null,
    }))
}

function transitionLabel(from: Status, to: Status, role: Role) {
  if (to === 'onay_bekliyor') return 'Onaya gönder'
  if (to === 'yayinda') return from === 'onay_bekliyor' ? 'Onayla ve yayınla' : from === 'opsiyonlu' ? 'Opsiyonu kaldır' : from === 'taslak' ? 'Doğrudan yayınla' : 'Yeniden yayınla'
  if (to === 'taslak') return from === 'onay_bekliyor' ? (role === 'superadmin' ? 'Düzeltme iste' : 'Onaydan geri çek') : 'Taslağa al'
  if (to === 'opsiyonlu') return 'Opsiyonla (kapora alındı)'
  if (to === 'satildi') return 'Satıldı olarak kapat'
  if (to === 'kiralandi') return 'Kiralandı olarak kapat'
  if (to === 'pasif') return 'Yayından kaldır (pasif)'
  return 'Arşivle'
}
