import { Injectable, Logger } from '@nestjs/common';
import { Watch } from '@prisma/client';
import * as cheerio from 'cheerio';
import { BROWSER_HEADERS, Collector, Offer, parsePrice, storeFromUrl } from './collector.types';

/**
 * Coletor genérico para páginas de produto.
 *
 * Quase toda loja grande (KaBuM, Pichau, Terabyte, Amazon, Magalu...) publica
 * os dados do produto em JSON-LD (schema.org/Product) para o Google. Lendo isso
 * a gente não depende do layout da página — que é o que mais quebra em scraping.
 * Se não houver JSON-LD, tenta as meta tags de preço (Open Graph / product:price).
 */
@Injectable()
export class ProductPageCollector implements Collector {
  readonly name = 'product-page';
  private readonly logger = new Logger(ProductPageCollector.name);

  supports(watch: Watch): boolean {
    return watch.type === 'PRODUCT_URL' && !!watch.url;
  }

  async collect(watch: Watch): Promise<Offer[]> {
    const url = watch.url!;
    const res = await fetch(url, { headers: BROWSER_HEADERS, redirect: 'follow' });
    if (!res.ok) {
      throw new Error(
        `HTTP ${res.status} em ${storeFromUrl(url)}` +
          (res.status === 403 || res.status === 503 ? ' (provável bloqueio anti-bot)' : ''),
      );
    }
    const html = await res.text();
    const $ = cheerio.load(html);
    const store = storeFromUrl(url);

    const fromJsonLd = this.fromJsonLd($, url, store);
    if (fromJsonLd) return [fromJsonLd];

    const fromMeta = this.fromMeta($, url, store);
    if (fromMeta) return [fromMeta];

    this.logger.warn(`Nenhum preço encontrado em ${url}`);
    return [];
  }

  private fromJsonLd($: cheerio.CheerioAPI, url: string, store: string): Offer | null {
    const blocks = $('script[type="application/ld+json"]')
      .map((_, el) => $(el).contents().text())
      .get();

    for (const raw of blocks) {
      let data: unknown;
      try {
        data = JSON.parse(raw.trim());
      } catch {
        continue;
      }
      const product = this.findProduct(data);
      if (!product) continue;

      const offers = ([] as any[]).concat(product.offers ?? []);
      let best: { price: number; inStock: boolean } | null = null;

      for (const offer of offers) {
        const price =
          parsePrice(offer?.price) ?? parsePrice(offer?.lowPrice) ?? parsePrice(offer?.priceSpecification?.price);
        if (price == null) continue;
        const availability = String(offer?.availability ?? '');
        const inStock = availability === '' || /InStock|LimitedAvailability|PreOrder/i.test(availability);
        if (!best || price < best.price) best = { price, inStock };
      }

      if (best) {
        return {
          title: String(product.name ?? $('title').text()).trim(),
          price: best.price,
          url,
          store,
          inStock: best.inStock,
          imageUrl: this.image(product.image) ?? $('meta[property="og:image"]').attr('content'),
        };
      }
    }
    return null;
  }

  /** Procura recursivamente um objeto com @type Product (pode vir em array ou @graph). */
  private findProduct(node: any): any | null {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = this.findProduct(item);
        if (found) return found;
      }
      return null;
    }
    const type = ([] as string[]).concat(node['@type'] ?? []);
    if (type.some((t) => /^(Product|ProductGroup)$/i.test(t))) return node;
    if (node['@graph']) return this.findProduct(node['@graph']);
    return null;
  }

  private fromMeta($: cheerio.CheerioAPI, url: string, store: string): Offer | null {
    const rawPrice =
      $('meta[property="product:price:amount"]').attr('content') ??
      $('meta[property="og:price:amount"]').attr('content') ??
      $('meta[itemprop="price"]').attr('content');
    const price = parsePrice(rawPrice);
    if (price == null) return null;
    const title = $('meta[property="og:title"]').attr('content') ?? $('title').text();
    return { title: title.trim(), price, url, store, inStock: true, imageUrl: $('meta[property="og:image"]').attr('content') };
  }

  /** JSON-LD "image" pode ser string, array de strings ou ImageObject. */
  private image(img: any): string | undefined {
    const first = Array.isArray(img) ? img[0] : img;
    if (typeof first === 'string') return first;
    if (first && typeof first.url === 'string') return first.url;
    return undefined;
  }
}
