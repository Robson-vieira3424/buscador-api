import { Injectable } from '@nestjs/common';
import { Watch } from '@prisma/client';
import { Collector, Offer } from './collector.types';
import { MercadoLivreCollector } from './mercadolivre.collector';
import { ProductPageCollector } from './product-page.collector';

@Injectable()
export class CollectorsService {
  private readonly collectors: Collector[];

  constructor(productPage: ProductPageCollector, mercadoLivre: MercadoLivreCollector) {
    this.collectors = [productPage, mercadoLivre];
  }

  /** Coleta ofertas e aplica os filtros de palavras do watch. */
  async collect(watch: Watch): Promise<Offer[]> {
    const collector = this.collectors.find((c) => c.supports(watch));
    if (!collector) {
      throw new Error(
        watch.type === 'SEARCH'
          ? 'Nenhum coletor de busca habilitado (configure o Mercado Livre no .env)'
          : 'Watch sem URL',
      );
    }
    const offers = await collector.collect(watch);
    return offers.filter((o) => this.matches(o.title, watch));
  }

  private matches(title: string, watch: Watch): boolean {
    const t = normalize(title);
    if (watch.mustInclude.some((w) => !t.includes(normalize(w)))) return false;
    if (watch.mustExclude.some((w) => t.includes(normalize(w)))) return false;
    return true;
  }
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
