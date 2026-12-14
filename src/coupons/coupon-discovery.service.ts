import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Coupon, CouponSource } from '@prisma/client';
import { BROWSER_HEADERS } from '../collectors/collector.types';
import { escapeHtml, TelegramService } from '../notifier/telegram.service';
import { extractCoupons } from './coupon-extractor';
import { parseCouponText } from './coupon-rules.parser';
import { CouponInput, CouponsService, ruleText } from './coupons.service';

export interface CouponSourceConfig {
  name: string;
  source: CouponSource;
  store: string; // loja a que os cupons dessa página pertencem
  storeDomain: string; // usado para reconhecer links de seleção
  url: string;
}

const DEFAULT_SOURCES: CouponSourceConfig[] = [
  { name: 'kabum', source: 'KABUM', store: 'kabum', storeDomain: 'kabum.com.br', url: 'https://www.kabum.com.br/hotsite/cupons' },
  { name: 'cuponomia', source: 'CUPONOMIA', store: 'kabum', storeDomain: 'kabum.com.br', url: 'https://www.cuponomia.com.br/desconto/kabum' },
];

export interface DiscoveryReport {
  source: string;
  url: string;
  status: 'ok' | 'error';
  error?: string;
  found: number;
  created: number;
  candidates?: Array<CouponInput & { skipped?: string }>;
}

// produtos fora de hardware de PC — cupons só deles não interessam
const OFF_TOPIC =
  /\b(iphone|ipad|apple|macbook|airpods|jbl|fones?|caixas?\s+de\s+som|smartphones?|celulares?|notebooks?|smart\s*tv|tvs?|televis\w*|ar[\s-]condicionado|geladeiras?|eletrodom\w*|cadeiras?|headsets?|teclados?|mouses?|perif[ée]ricos|consoles?|playstation|ps5|xbox|nintendo|smartwatch\w*|rel[óo]gios?|impressoras?|c[âa]meras?|drones?|projetor\w*|roteador\w*|tablets?|jogos?|games?|gta|gift\s*cards?|rob[ôo]s?|aspirador\w*|coolers?|water\s*coolers?|controles?|acess[óo]rios|monitor(?:es)?|gabinetes?|fontes?|mem[óo]rias?|placas?[\s-]m[ãa]e|webcams?|microfones?|estabilizador\w*|nobreaks?|kits?\s+upgrade|livros?|brinquedos?|ferramentas?)\b/i;
// hardware que você monitora — se aparecer, o cupom interessa mesmo citando outra coisa
const ON_TOPIC = /placas?\s+de\s+v[ií]deo|\bgpus?\b|\bssds?\b|processador|\bhardware\b|\bcpus?\b|\bradeon\b|\brtx\b|\bryzen\b/i;

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

@Injectable()
export class CouponDiscoveryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CouponDiscoveryService.name);
  private running = false;

  constructor(
    private readonly coupons: CouponsService,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap() {
    // COUPON_DISCOVERY_MINUTES (padrão 5). COUPON_DISCOVERY_HOURS ainda é aceito por compatibilidade.
    const rawMin = this.config.get('COUPON_DISCOVERY_MINUTES');
    const rawHours = this.config.get('COUPON_DISCOVERY_HOURS');
    const minutes = rawMin != null ? Number(rawMin) : rawHours != null ? Number(rawHours) * 60 : 5;
    if (!minutes) {
      this.logger.log('Descoberta de cupons desligada (COUPON_DISCOVERY_MINUTES=0)');
      return;
    }
    const safe = Math.max(minutes, 5); // menos que 5 min é pedir bloqueio
    const interval = setInterval(() => void this.discover(), safe * 60_000);
    this.scheduler.addInterval('coupon-discovery', interval);
    this.logger.log(`Descoberta de cupons a cada ${safe} min`);
    if (this.config.get('RUN_ON_START') !== 'false') setTimeout(() => void this.discover(), 60_000);
  }

  sources(): CouponSourceConfig[] {
    const raw = this.config.get<string>('COUPON_SOURCES');
    if (!raw) return DEFAULT_SOURCES;
    try {
      return JSON.parse(raw);
    } catch {
      this.logger.error('COUPON_SOURCES não é um JSON válido — usando as fontes padrão');
      return DEFAULT_SOURCES;
    }
  }

  /** Lê as fontes, grava cupons novos como PENDING e avisa no Telegram. dryRun = só mostra o que leu. */
  async discover(opts: { dryRun?: boolean; only?: string } = {}): Promise<DiscoveryReport[]> {
    if (!opts.dryRun) {
      if (this.running) return [];
      this.running = true;
    }
    const reports: DiscoveryReport[] = [];
    const created: Coupon[] = [];
    try {
      for (const src of this.sources().filter((s) => !opts.only || s.name === opts.only)) {
        const report: DiscoveryReport = { source: src.name, url: src.url, status: 'ok', found: 0, created: 0 };
        reports.push(report);
        try {
          const res = await fetch(src.url, { headers: BROWSER_HEADERS, redirect: 'follow' });
          if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 403 ? ' (bloqueio anti-bot)' : ''}`);
          const inputs = this.toInputs(extractCoupons(await res.text(), src.url, src.storeDomain), src);
          report.found = inputs.filter((i) => !i.skipped).length;
          if (opts.dryRun) {
            report.candidates = inputs;
            continue;
          }
          for (const input of inputs) {
            if (input.skipped) continue;
            const { coupon, created: isNew } = await this.coupons.upsertDiscovered(input);
            if (isNew) {
              report.created++;
              created.push(coupon);
            }
          }
        } catch (err) {
          report.status = 'error';
          report.error = (err as Error).message;
          this.logger.warn(`[${src.name}] ${report.error}`);
        }
      }
      if (created.length) await this.notify(created);
      this.logger.log(`Descoberta de cupons: ${created.length} novo(s)`);
    } finally {
      if (!opts.dryRun) this.running = false;
    }
    return reports;
  }

  private toInputs(candidates: ReturnType<typeof extractCoupons>, src: CouponSourceConfig) {
    const out: Array<CouponInput & { skipped?: string }> = [];
    for (const c of candidates) {
      const r = parseCouponText(c.text);
      if (!r.discountType || r.value == null) continue;
      if (r.discountType === 'PERCENT' && (r.value <= 0 || r.value > 90)) continue;
      const code = c.code ?? r.code ?? null;
      const input: CouponInput & { skipped?: string } = {
        code,
        store: src.store,
        title: c.text.slice(0, 160),
        discountType: r.discountType,
        value: r.value,
        minPurchase: r.minPurchase ?? null,
        maxDiscount: r.maxDiscount ?? null,
        scope: c.selectionUrl ? 'LISTED' : r.scope,
        categories: r.categories,
        excludes: r.excludes,
        selectionUrl: c.selectionUrl ?? null,
        productIds: [],
        validUntil: r.validUntil ?? null,
        status: this.initialStatus(r.firstPurchaseOnly, c.selectionUrl ? 'LISTED' : r.scope, c.text),
        source: src.source,
        sourceUrl: c.link ?? src.url,
        rawText: c.text,
      };
      if (r.validUntil && r.validUntil.getTime() < Date.now()) input.skipped = 'vencido';
      out.push(input);
    }
    return out;
  }

  /**
   * Status de um cupom recém-descoberto:
   * - primeira compra → IGNORED (fica registrado, não entra no cálculo)
   * - todo o site / categoria → ACTIVE automaticamente (vale como 🟡 PROBABLE), a não ser que
   *   COUPON_AUTO_ACTIVATE=false
   * - lista de produtos → PENDING, mas já vale sozinho para os produtos que estão na lista (🟢)
   * - "produtos selecionados" sem lista → PENDING: não dá para saber se vale, só avisa
   */
  private initialStatus(firstPurchaseOnly: boolean, scope: CouponInput['scope'], text = ''): CouponInput['status'] {
    if (firstPurchaseOnly) return 'IGNORED';
    // cupom de produto que você não monitora (iPad, JBL, ar-condicionado...) fica registrado como IGNORED, sem aviso
    if (scope !== 'SITEWIDE' && OFF_TOPIC.test(text) && !ON_TOPIC.test(text)) return 'IGNORED';
    const auto = this.config.get('COUPON_AUTO_ACTIVATE') !== 'false';
    if (auto && (scope === 'SITEWIDE' || scope === 'CATEGORY')) return 'ACTIVE';
    return 'PENDING';
  }

  /**
   * Um aviso por rodada, só com o que importa:
   * - ✅ cupons que VALEM para produtos que você monitora (lista confirma, ou regra geral ativa)
   * - ❔ cupons genéricos ("produtos selecionados", sem produto citado) que PODEM valer
   * Cupons de outros produtos/categorias ficam gravados em silêncio (veja GET /coupons).
   */
  private async notify(created: Coupon[]) {
    const watched = await this.coupons.watchedCategories();
    const valid: string[] = [];
    const maybe: string[] = [];
    let hot = false;

    for (const coupon of created) {
      if (coupon.status === 'IGNORED') continue;
      const code = coupon.code ? `<code>${escapeHtml(coupon.code)}</code>` : '<i>sem código (via link)</i>';

      const affected = await this.coupons.affectedBy(coupon);
      if (affected.length) {
        for (const a of affected.slice(0, 3)) {
          hot ||= a.belowTarget;
          valid.push(
            `• ${code} ${escapeHtml(ruleText(coupon))}\n  ${escapeHtml(a.name)}: <s>${brl(a.price)}</s> → <b>${brl(a.finalPrice)}</b>` +
              `${a.confidence === 'PROBABLE' ? ' 🟡 conferir no carrinho' : ' 🟢'}${a.belowTarget ? ' 🚨 <b>no seu alvo!</b>' : ''}`,
          );
        }
        continue;
      }

      // categoria que você não monitora (ex.: cupom só de SSD e você só monitora GPU): silencioso
      if (coupon.scope === 'CATEGORY' && !coupon.categories.some((c) => watched.has(c))) continue;
      // genérico, sem lista: pode valer — mostra o "se valer" com o melhor caso
      if (coupon.status === 'PENDING' && (coupon.scope === 'UNKNOWN' || coupon.scope === 'LISTED')) {
        const hypo = (await this.coupons.hypothetical(coupon)).sort((a, b) => a.finalPrice - b.finalPrice)[0];
        maybe.push(
          `• ${code} ${escapeHtml(coupon.title.slice(0, 90))}` +
            (hypo ? `\n  se valer: ${escapeHtml(hypo.name)} → ${brl(hypo.finalPrice)}` : '') +
            ` · <code>/coupons/${coupon.id}</code>`,
        );
      }
    }

    if (!valid.length && !maybe.length) return;
    const lines = [`${hot ? '🚨 ' : ''}🎟️ <b>Cupons novos</b>`];
    if (valid.length) lines.push('', '<b>✅ Valem para o que você monitora</b>', ...valid.slice(0, 8));
    if (maybe.length) {
      lines.push('', '<b>❔ Podem valer</b> (a loja não diz quais produtos; ative se conferir)', ...maybe.slice(0, 5));
      if (maybe.length > 5) lines.push(`… e mais ${maybe.length - 5} em GET /coupons?status=PENDING`);
    }
    try {
      await this.telegram.send(lines.join('\n'));
    } catch (err) {
      this.logger.warn(`Falha ao avisar cupons: ${(err as Error).message}`);
    }
  }
}
