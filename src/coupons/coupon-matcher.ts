import { Category, Coupon, CouponConfidence } from '@prisma/client';

/** O mínimo de uma oferta que o cruzador precisa. */
export interface MatchableOffer {
  title: string;
  price: number;
  url: string;
  store: string;
}

export interface CouponMatch {
  coupon: Coupon;
  confidence: CouponConfidence;
  discount: number;
  finalPrice: number;
}

const CATEGORY_LABELS: Record<Category, string[]> = {
  GPU: ['placa de vídeo', 'placa de video', 'placas de vídeo', 'gpu'],
  SSD: ['ssd', 'armazenamento'],
  CPU: ['processador', 'processadores', 'cpu'],
  OTHER: [],
};

/**
 * Código estável do produto dentro da loja, usado para cruzar com a lista da seleção do cupom.
 * KaBuM:    /produto/779095/...      → 779095
 * Terabyte: /produto/12345/...       → 12345
 * ML:       MLB-1234567 / MLB1234567 → MLB1234567
 * Outros:   último trecho do caminho (slug)
 */
export function productKey(url: string): string | null {
  try {
    const u = new URL(url);
    const prod = u.pathname.match(/\/produto\/(\d+)/);
    if (prod) return prod[1];
    const mlb = url.match(/MLB-?(\d{6,})/i);
    if (mlb) return `MLB${mlb[1]}`;
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last ?? null;
  } catch {
    return null;
  }
}

export function normalizeStore(s: string): string {
  return s.toLowerCase().replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]/g, '');
}

function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function discountFor(coupon: Coupon, price: number): number {
  const value = Number(coupon.value);
  let d = coupon.discountType === 'PERCENT' ? (price * value) / 100 : value;
  if (coupon.maxDiscount != null) d = Math.min(d, Number(coupon.maxDiscount));
  d = Math.min(d, price);
  return Math.round(d * 100) / 100;
}

/**
 * Decide se um cupom vale para uma oferta e com que certeza.
 *
 * - Cupons IGNORED/EXPIRED/vencidos ou de outra loja: nunca.
 * - Palavra excluída no título ou na categoria ("exceto placas de vídeo"): nunca.
 * - Compra mínima não atingida: nunca.
 * - LISTED: só se o código do produto está na lista → CONFIRMED.
 * - SITEWIDE / CATEGORY (com a categoria certa): PROBABLE se veio da descoberta,
 *   CONFIRMED se foi você que cadastrou ou confirmou (status ACTIVE manual).
 * - UNKNOWN ("produtos selecionados" sem lista): só se você ativou → CONFIRMED.
 * - Cupons PENDING só entram quando a lista confirma o produto.
 */
export function matchCoupon(
  coupon: Coupon,
  offer: MatchableOffer,
  category: Category,
  now = new Date(),
): CouponMatch | null {
  if (coupon.status === 'IGNORED' || coupon.status === 'EXPIRED') return null;
  if (coupon.validUntil && coupon.validUntil.getTime() < now.getTime()) return null;
  if (normalizeStore(coupon.store) !== normalizeStore(offer.store)) return null;
  if (coupon.minPurchase != null && offer.price < Number(coupon.minPurchase)) return null;

  const title = norm(offer.title);
  const catWords = CATEGORY_LABELS[category].map(norm);
  for (const ex of coupon.excludes.map(norm)) {
    if (!ex) continue;
    if (title.includes(ex) || catWords.some((w) => w.includes(ex) || ex.includes(w))) return null;
  }

  const trusted = coupon.status === 'ACTIVE' && coupon.source === 'MANUAL';
  let confidence: CouponConfidence | null = null;

  switch (coupon.scope) {
    case 'LISTED': {
      const key = productKey(offer.url);
      confidence = key && coupon.productIds.includes(key) ? 'CONFIRMED' : null;
      break;
    }
    case 'SITEWIDE':
      if (coupon.status === 'ACTIVE') confidence = trusted ? 'CONFIRMED' : 'PROBABLE';
      break;
    case 'CATEGORY':
      if (coupon.status === 'ACTIVE' && coupon.categories.includes(category)) {
        confidence = trusted ? 'CONFIRMED' : 'PROBABLE';
      }
      break;
    case 'UNKNOWN':
      if (coupon.status === 'ACTIVE') confidence = 'CONFIRMED';
      break;
  }
  if (!confidence) return null;

  const discount = discountFor(coupon, offer.price);
  if (discount <= 0) return null;
  return { coupon, confidence, discount, finalPrice: Math.round((offer.price - discount) * 100) / 100 };
}

/** Melhor cupom para a oferta: maior desconto; no empate, o CONFIRMED ganha. */
export function bestCoupon(
  coupons: Coupon[],
  offer: MatchableOffer,
  category: Category,
  now = new Date(),
): CouponMatch | null {
  let best: CouponMatch | null = null;
  for (const c of coupons) {
    const m = matchCoupon(c, offer, category, now);
    if (!m) continue;
    if (
      !best ||
      m.discount > best.discount ||
      (m.discount === best.discount && m.confidence === 'CONFIRMED' && best.confidence !== 'CONFIRMED')
    ) {
      best = m;
    }
  }
  return best;
}
