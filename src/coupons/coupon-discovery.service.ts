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
  /\b(iphone|ipad|apple|macbook|airpods|jbl|fones?|caixas?\s+de\s+som|smartphones?|celulares?|notebooks?|smart\s*tv|tvs?|televis|ar[\s-]condicionado|geladeira|eletrodom|cadeiras?|headsets?|teclados?|mouses?|perif[ée]ricos|consoles?|playstation|xbox|nintendo|smartwatch|rel[óo]gio|impressoras?|c[âa]meras?|drones?|projetor|roteador|tablets?)\b/i;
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
    if (scope === 'UNKNOWN' && OFF_TOPIC.test(text) && !ON_TOPIC.test(text)) return 'IGNORED';
    const auto = this.config.get('COUPON_AUTO_ACTIVATE') !== 'false';
    if (auto && (scope === 'SITEWIDE' || scope === 'CATEGORY')) return 'ACTIVE';
    return 'PENDING';
  }

  private async notify(created: Coupon[]) {
    const relevant = created.filter((c) => c.status !== 'IGNORED');
    for (const coupon of relevant.slice(0, 5)) {
      const affected = await this.coupons.affectedBy(coupon);
      const hot = affected.some((a) => a.belowTarget);
      const lines = [
        `${hot ? '🚨 ' : ''}🎟️ <b>Cupom novo na ${escapeHtml(coupon.store)}</b>${coupon.code ? `: <code>${escapeHtml(coupon.code)}</code>` : ''}`,
        escapeHtml(ruleText(coupon)),
        `<i>${escapeHtml(coupon.title.slice(0, 140))}</i>`,
      ];
      if (affected.length) {
        lines.push('', '✅ <b>Vale para:</b>');
        for (const a of affected.slice(0, 5)) {
          const flag = a.belowTarget ? ' 🚨 <b>abaixo do seu alvo!</b>' : '';
          lines.push(`• ${escapeHtml(a.name)}: <s>${brl(a.price)}</s> → <b>${brl(a.finalPrice)}</b>${a.confidence === 'PROBABLE' ? ' (conferir)' : ''}${flag}`);
        }
      } else {
        const hypo = await this.coupons.hypothetical(coupon);
        if (hypo.length) {
          lines.push('', 'Não consegui confirmar se vale para as suas placas. <b>Se valer:</b>');
          for (const h of hypo.slice(0, 3)) lines.push(`• ${escapeHtml(h.name)}: <s>${brl(h.price)}</s> → ${brl(h.finalPrice)}`);
          lines.push(`Para ativar: <code>PATCH /coupons/${coupon.id}</code> com status ACTIVE (ou pelo painel)`);
        }
      }
      if (coupon.sourceUrl) lines.push('', `<a href="${escapeHtml(coupon.sourceUrl)}">Ver na fonte</a>`);
      try {
        await this.telegram.send(lines.join('\n'));
      } catch (err) {
        this.logger.warn(`Falha ao avisar cupom ${coupon.id}: ${(err as Error).message}`);
      }
    }
    if (relevant.length > 5) {
      await this.telegram.send(`🎟️ E mais ${relevant.length - 5} cupom(ns) novo(s) — veja em GET /coupons?status=PENDING`).catch(() => undefined);
    }
  }
}
