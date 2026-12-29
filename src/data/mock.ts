import type { NewListing } from '../db/schema'

type Seed = Omit<NewListing, 'createdAt' | 'agentId' | 'images' | 'highlights' | 'lat' | 'lng'> & { id: number; image: string; postedDaysAgo: number }

// Demo danışmanlar: isimler ve numaralar gerçek değildir. E-postaları olmadığı için panele giriş yapamazlar.
export const mockAgents = [
  { id: 1, slug: 'emre-yildiz', name: 'Emre Yıldız', title: 'Portföy Sorumlusu', phone: '905550000001', photo: '/images/danisman-1.webp' },
  { id: 2, slug: 'selin-kaya', name: 'Selin Kaya', title: 'Portföy Sorumlusu', phone: '905550000002', photo: '/images/danisman-2.webp' },
  { id: 3, slug: 'burak-demir', name: 'Burak Demir', title: 'Ticari Gayrimenkul Danışmanı', phone: '905550000003', photo: '/images/danisman-3.webp' },
]

/** İlan id → danışman, öne çıkan özellikler ve harita konumu. Galeri fotoğrafları kapak adından türetilir (-2, -3, -4). */
const extras: Record<number, { agent: string; highlights: string[]; lat: number; lng: number }> = {
  1: { agent: 'emre-yildiz', highlights: ['Ebeveyn banyosu', 'Balkon', 'Açık mutfak', 'Kapalı otopark', 'Asansör', 'Güvenlik'], lat: 40.9247, lng: 29.1311 },
  2: { agent: 'selin-kaya', highlights: ['Balkon', 'Asansör', 'Beyaz eşyalı', 'Metroya yakın'], lat: 40.953, lng: 29.094 },
  3: { agent: 'selin-kaya', highlights: ['Özel havuz', 'Bahçe', 'Eşyalı', 'Açık otopark', 'Ebeveyn banyosu', 'Barbekü'], lat: 37.054, lng: 28.325 },
  4: { agent: 'burak-demir', highlights: ['Konut imarlı', 'Yola cepheli', 'Elektrik ve su hazır', 'Tek tapu'], lat: 41.143, lng: 28.461 },
  5: { agent: 'burak-demir', highlights: ['Kapalı otopark', 'Asansör', 'Güvenlik', 'Yükseltilmiş döşeme', 'Metroya yakın'], lat: 41.081, lng: 29.011 },
  6: { agent: 'emre-yildiz', highlights: ['Balkon', 'Açık mutfak', 'Asansör', 'Ebeveyn banyosu'], lat: 38.437, lng: 27.143 },
  7: { agent: 'selin-kaya', highlights: ['Özel havuz', 'Eşyalı', 'Açık otopark', 'Güvenlik', 'Barbekü'], lat: 37.034, lng: 27.43 },
  8: { agent: 'emre-yildiz', highlights: ['Kapalı havuz', 'Kapalı otopark', 'Asansör', 'Güvenlik', 'Balkon', 'Spor salonu'], lat: 40.992, lng: 29.127 },
  9: { agent: 'selin-kaya', highlights: ['Bahçe', 'Şömine', 'Açık otopark', 'Balkon'], lat: 40.691, lng: 30.268 },
  10: { agent: 'emre-yildiz', highlights: ['Eşyalı', 'Asansör', 'Açık mutfak', 'İskeleye yakın'], lat: 41.043, lng: 29.007 },
  11: { agent: 'burak-demir', highlights: ['Köşe konum', 'Geniş vitrin', 'İskanlı', 'Cadde üzeri'], lat: 40.99, lng: 29.025 },
  12: { agent: 'emre-yildiz', highlights: ['Şömine', 'Teras', 'Kapalı otopark', 'Asansör', 'Güvenlik', 'Ebeveyn banyosu'], lat: 39.9, lng: 32.86 },
}

// Demo verisi: `npm run db:seed` bunu veritabanına "Yayında" portföyler olarak yazar.
const seeds: Seed[] = [
  {
    id: 1, slug: 'maltepe-deniz-manzarali-3-1-daire', title: "Maltepe'de Deniz Manzaralı 3+1 Daire",
    listingType: 'satilik', category: 'konut', city: 'İstanbul', district: 'Maltepe', price: 12_500_000,
    rooms: '3+1', areaM2: 145, floor: '5. Kat', feature: 'Deniz Manzaralı', image: '/images/daire-maltepe.webp', featured: true,
    floorNo: 5, buildingAge: 2, bathrooms: 2, heating: 'Kombi (Doğalgaz)', balcony: true, elevator: true, parking: true, furnished: false, inSite: true, creditEligible: true,
    postedDaysAgo: 2,
    description: 'Sahile yürüme mesafesinde, yeni binada, deniz manzaralı ve geniş balkonlu 3+1 daire. Kapalı otopark, asansör ve site güvenliği mevcut.',
  },
  {
    id: 2, slug: 'bostanci-genis-2-1-kiralik-daire', title: "Bostancı'da Geniş 2+1 Kiralık Daire",
    listingType: 'kiralik', category: 'konut', city: 'İstanbul', district: 'Kadıköy', price: 48_000,
    rooms: '2+1', areaM2: 90, floor: '3. Kat', feature: null, image: '/images/daire-bostanci.webp', featured: true,
    floorNo: 3, buildingAge: 12, bathrooms: 1, heating: 'Kombi (Doğalgaz)', balcony: true, elevator: true, parking: false, furnished: false, inSite: false, creditEligible: null,
    postedDaysAgo: 0.5,
    description: 'Bostancı sahiline ve metroya yakın, ferah salonlu, doğal ışık alan 2+1 kiralık daire. Beyaz eşyalı, doğalgaz kombili.',
  },
  {
    id: 3, slug: 'akyaka-ozel-havuzlu-villa', title: "Akyaka'da Özel Havuzlu Villa",
    listingType: 'satilik', category: 'villa', city: 'Muğla', district: 'Ula', price: 28_000_000,
    rooms: '4+1', areaM2: 220, floor: null, feature: 'Villa', image: '/images/villa-akyaka.webp', featured: true,
    floorNo: null, buildingAge: 6, bathrooms: 3, heating: 'Klima', balcony: true, elevator: false, parking: true, furnished: true, inSite: false, creditEligible: true,
    postedDaysAgo: 5,
    description: 'Akyaka merkezine 5 dakika, 600 m² bahçe içinde, özel yüzme havuzlu müstakil 4+1 villa. Doğa manzaralı, eşyalı teslim.',
  },
  {
    id: 4, slug: 'catalca-yatirimlik-arsa', title: "Çatalca'da Yatırımlık Arsa",
    listingType: 'satilik', category: 'arsa', city: 'İstanbul', district: 'Çatalca', price: 7_500_000,
    rooms: null, areaM2: 2500, floor: null, feature: 'İmarlı', image: '/images/arsa-catalca.webp', featured: true,
    creditEligible: false,
    postedDaysAgo: 20,
    description: 'Köy yerleşik alanına yakın, yola cepheli, konut imarlı 2.500 m² yatırımlık arsa. Elektrik ve su parsel sınırında.',
  },
  {
    id: 5, slug: 'levent-manzarali-kiralik-ofis', title: "Levent'te Manzaralı Kiralık Ofis",
    listingType: 'kiralik', category: 'isyeri', city: 'İstanbul', district: 'Beşiktaş', price: 185_000,
    rooms: null, areaM2: 320, floor: '18. Kat', feature: 'Ofis', image: '/images/ofis-levent.webp', featured: false,
    floorNo: 18, buildingAge: 8, bathrooms: 2, heating: 'Merkezi', balcony: false, elevator: true, parking: true, furnished: false, inSite: false, creditEligible: null,
    postedDaysAgo: 9,
    description: 'Metro çıkışında A sınıfı plazada, şehir manzaralı açık ofis katı. Yükseltilmiş döşeme, 7/24 güvenlik ve otopark.',
  },
  {
    id: 6, slug: 'alsancak-deniz-manzarali-3-1-daire', title: "Alsancak'ta Deniz Manzaralı 3+1 Daire",
    listingType: 'satilik', category: 'konut', city: 'İzmir', district: 'Konak', price: 16_900_000,
    rooms: '3+1', areaM2: 160, floor: '7. Kat', feature: null, image: '/images/daire-alsancak.webp', featured: false,
    floorNo: 7, buildingAge: 24, bathrooms: 2, heating: 'Merkezi', balcony: true, elevator: true, parking: false, furnished: false, inSite: false, creditEligible: true,
    postedDaysAgo: 13,
    description: 'Kordon’a iki sokak mesafede, tamamen yenilenmiş, ada mutfaklı ve körfez manzaralı 3+1 daire.',
  },
  {
    id: 7, slug: 'bodrum-deniz-manzarali-gunluk-kiralik-villa', title: "Bodrum'da Deniz Manzaralı Günlük Kiralık Villa",
    listingType: 'gunluk', category: 'villa', city: 'Muğla', district: 'Bodrum', price: 18_500,
    rooms: '3+1', areaM2: 180, floor: null, feature: 'Villa', image: '/images/villa-bodrum.webp', featured: false,
    floorNo: null, buildingAge: 10, bathrooms: 2, heating: 'Klima', balcony: true, elevator: false, parking: true, furnished: true, inSite: true, creditEligible: null,
    postedDaysAgo: 1,
    description: 'Koya hâkim tepede, geniş teraslı, 6 kişilik taş villa. Plaja araçla 5 dakika, haftalık temizlik dahil.',
  },
  {
    id: 8, slug: 'atasehir-rezidans-projesi-2-1', title: "Ataşehir'de Yeni Rezidans Projesi 2+1",
    listingType: 'satilik', category: 'proje', city: 'İstanbul', district: 'Ataşehir', price: 9_750_000,
    rooms: '2+1', areaM2: 105, floor: '12. Kat', feature: 'Proje', image: '/images/rezidans-atasehir.webp', featured: false,
    floorNo: 12, buildingAge: 0, bathrooms: 2, heating: 'Yerden Isıtma', balcony: true, elevator: true, parking: true, furnished: false, inSite: true, creditEligible: true,
    postedDaysAgo: 4,
    description: 'Finans merkezine komşu, 2027 teslimli rezidans projesinde peyzaj manzaralı 2+1 daire. Sosyal tesis ve kapalı havuz.',
  },
  {
    id: 9, slug: 'sapanca-bahceli-mustakil-ev', title: "Sapanca'da Bahçeli Müstakil Ev",
    listingType: 'satilik', category: 'konut', city: 'Sakarya', district: 'Sapanca', price: 8_900_000,
    rooms: '4+1', areaM2: 190, floor: null, feature: 'Müstakil', image: '/images/mustakil-sapanca.webp', featured: false,
    floorNo: 0, buildingAge: 15, bathrooms: 2, heating: 'Soba', balcony: true, elevator: false, parking: true, furnished: false, inSite: false, creditEligible: true,
    postedDaysAgo: 27,
    description: 'Göle 10 dakika, 800 m² bahçe içinde, meyve ağaçlı iki katlı müstakil ev. Şömineli salon, açık otopark.',
  },
  {
    id: 10, slug: 'besiktas-esyali-kiralik-studyo', title: "Beşiktaş'ta Eşyalı Kiralık Stüdyo",
    listingType: 'kiralik', category: 'konut', city: 'İstanbul', district: 'Beşiktaş', price: 32_000,
    rooms: '1+0', areaM2: 42, floor: '2. Kat', feature: 'Eşyalı', image: '/images/studyo-besiktas.webp', featured: false,
    floorNo: 2, buildingAge: 4, bathrooms: 1, heating: 'Klima', balcony: false, elevator: true, parking: false, furnished: true, inSite: false, creditEligible: null,
    postedDaysAgo: 3,
    description: 'Çarşıya ve iskeleye yürüme mesafesinde, tüm eşyaları yeni, öğrenci ve çalışana uygun stüdyo daire.',
  },
  {
    id: 11, slug: 'kadikoy-cadde-uzeri-satilik-dukkan', title: "Kadıköy'de Cadde Üzeri Satılık Dükkan",
    listingType: 'satilik', category: 'isyeri', city: 'İstanbul', district: 'Kadıköy', price: 21_500_000,
    rooms: null, areaM2: 120, floor: 'Giriş Katı', feature: 'Dükkan', image: '/images/dukkan-kadikoy.webp', featured: false,
    floorNo: 0, buildingAge: 30, bathrooms: 1, heating: 'Klima', balcony: false, elevator: false, parking: false, furnished: false, inSite: false, creditEligible: true,
    postedDaysAgo: 6,
    description: 'Yoğun yaya trafiği olan caddede, köşe konumlu, geniş vitrinli dükkan. Kurumsal kiracıya uygun, iskanlı.',
  },
  {
    id: 12, slug: 'cankaya-somineli-5-2-dubleks', title: "Çankaya'da Şömineli 5+2 Dubleks",
    listingType: 'satilik', category: 'konut', city: 'Ankara', district: 'Çankaya', price: 19_800_000,
    rooms: '5+2', areaM2: 310, floor: '9. Kat', feature: 'Dubleks', image: '/images/dubleks-cankaya.webp', featured: false,
    floorNo: 9, buildingAge: 7, bathrooms: 4, heating: 'Yerden Isıtma', balcony: true, elevator: true, parking: true, furnished: false, inSite: true, creditEligible: true,
    postedDaysAgo: 11,
    description: 'Güvenlikli sitede, çift salonlu, şömineli ve teraslı çatı dubleksi. İki araçlık kapalı otopark, şehir manzarası.',
  },
]

/** İlan tarihleri "bugünden N gün önce" olarak hesaplanır ki demo güncel görünsün. */
export function mockListings() {
  const now = Date.now()
  return seeds.map(({ postedDaysAgo, ...l }) => {
    const { agent, ...extra } = extras[l.id]
    const createdAt = new Date(now - postedDaysAgo * 86_400_000)
    return {
      ...l,
      ...extra,
      agentId: mockAgents.find((a) => a.slug === agent)!.id,
      images: [2, 3, 4].map((n) => l.image.replace(/\.webp$/, `-${n}.webp`)),
      status: 'yayinda' as const,
      publishedAt: createdAt,
      updatedAt: createdAt,
      createdAt,
    }
  })
}
