import { Watch } from '@prisma/client';

/** Uma oferta encontrada por um coletor. */
export interface Offer {
  title: string;
  price: number;
  url: string;
  store: string;
  inStock: boolean;
  imageUrl?: string;
}

/**
 * Contrato de todo coletor. Para adicionar uma fonte nova,
 * basta implementar esta interface e registrar no CollectorsService.
 */
export interface Collector {
  readonly name: string;
  supports(watch: Watch): boolean;
  collect(watch: Watch): Promise<Offer[]>;
}

export const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

/** Converte "R$ 1.299,90", "1299.90" ou 1299.9 em número. */
export function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let s = value.replace(/[^\d.,]/g, '');
  if (!s) return null;
  // formato brasileiro: 1.299,90
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  // "1.549" sem centavos = milhar, não decimal
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function storeFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return host.split('.')[0];
  } catch {
    return 'desconhecida';
  }
}
