import { Injectable, Logger } from '@nestjs/common';
import { BROWSER_HEADERS } from '../collectors/collector.types';

const MAX_PAGES = 5;

/** Extrai códigos de produto de uma página de listagem (HTML ou JSON embutido). */
export function extractProductIds(html: string): string[] {
  const ids = new Set<string>();
  // links normais e escapados em JSON: /produto/779095  ou  \/produto\/779095
  for (const m of html.matchAll(/\\?\/produto\\?\/(\d{4,9})/g)) ids.add(m[1]);
  // Next.js: lista de produtos dentro do __NEXT_DATA__ ("code":779095,"name":...)
  const next = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (next) for (const m of next[1].matchAll(/"code"\s*:\s*(\d{5,9})\s*,\s*"name"/g)) ids.add(m[1]);
  return [...ids];
}

/**
 * Abre a página de "produtos selecionados" de um cupom e devolve os códigos dos produtos.
 * Tenta paginar (?page_number=N&page_size=100, padrão da KaBuM) enquanto aparecerem produtos novos.
 */
@Injectable()
export class SelectionResolver {
  private readonly logger = new Logger(SelectionResolver.name);

  async resolve(url: string): Promise<{ productIds: string[]; pages: number }> {
    const all = new Set<string>();
    let pages = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const pageUrl = this.withPage(url, page);
      const res = await fetch(pageUrl, { headers: BROWSER_HEADERS, redirect: 'follow' });
      if (!res.ok) {
        if (page === 1) throw new Error(`HTTP ${res.status} ao abrir a seleção do cupom`);
        break;
      }
      const before = all.size;
      extractProductIds(await res.text()).forEach((id) => all.add(id));
      pages = page;
      if (all.size === before) break; // página não trouxe nada novo
      await new Promise((r) => setTimeout(r, 1500));
    }
    this.logger.log(`Seleção ${url}: ${all.size} produtos em ${pages} página(s)`);
    return { productIds: [...all], pages };
  }

  private withPage(url: string, page: number): string {
    if (page === 1) return url;
    const u = new URL(url);
    u.searchParams.set('page_number', String(page));
    if (!u.searchParams.has('page_size')) u.searchParams.set('page_size', '100');
    return u.toString();
  }
}
