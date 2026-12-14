import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Coupon, Watch } from '@prisma/client';
import { Offer } from '../collectors/collector.types';
import { CollectorsService } from '../collectors/collectors.service';
import { bestCoupon, CouponMatch } from '../coupons/coupon-matcher';
import { CouponsService } from '../coupons/coupons.service';
import { escapeHtml, TelegramService } from '../notifier/telegram.service';
import { PrismaService } from '../prisma/prisma.service';

export interface CheckResult {
  watchId: number;
  name: string;
  offers: number;
  best?: Offer & {
    finalPrice: number;
    coupon?: { id: number; code: string | null; discount: number; confidence: string };
  };
  alerted?: string;
  error?: string;
}

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class MonitorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MonitorService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly collectors: CollectorsService,
    private readonly coupons: CouponsService,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap() {
    const minutes = Number(this.config.get('MONITOR_INTERVAL_MINUTES') ?? 60);
    const interval = setInterval(() => void this.runAll(), minutes * 60_000);
    this.scheduler.addInterval('monitor', interval);
    this.logger.log(`Monitor agendado a cada ${minutes} min`);
    if (this.config.get('RUN_ON_START') !== 'false') setTimeout(() => void this.runAll(), 10_000);
  }

  /** Verifica todos os watches ativos, um de cada vez (para não martelar as lojas). */
  async runAll(filter?: { store?: string }): Promise<CheckResult[]> {
    if (this.running) {
      this.logger.warn('Rodada anterior ainda em andamento, pulando');
      return [];
    }
    this.running = true;
    const results: CheckResult[] = [];
    try {
      await this.coupons.expireOld();
      const coupons = await this.coupons.usable();
      let watches = await this.prisma.watch.findMany({ where: { active: true } });
      if (filter?.store) {
        // só os watches daquela loja (usado quando um cupom novo é ativado)
        const store = filter.store;
        watches = watches.filter((w) => (w.url ?? '').includes(store) || (w.type === 'SEARCH' && store === 'mercadolivre'));
      }
      const delay = Number(this.config.get('DELAY_BETWEEN_REQUESTS_MS') ?? 3000);
      for (const watch of watches) {
        results.push(await this.check(watch, { coupons }));
        await sleep(delay);
      }
      const alerts = results.filter((r) => r.alerted).length;
      const errors = results.filter((r) => r.error).length;
      this.logger.log(`Rodada concluída: ${watches.length} itens, ${alerts} alertas, ${errors} erros`);
    } finally {
      this.running = false;
    }
    return results;
  }

  async check(watch: Watch, opts: { notify?: boolean; coupons?: Coupon[] } = {}): Promise<CheckResult> {
    const notify = opts.notify ?? true;
    const result: CheckResult = { watchId: watch.id, name: watch.name, offers: 0 };
    try {
      const coupons = opts.coupons ?? (await this.coupons.usable());
      const offers = (await this.collectors.collect(watch)).filter((o) => o.inStock);
      result.offers = offers.length;
      if (!offers.length) {
        await this.touch(watch.id, null);
        return result;
      }

      // melhor oferta = menor preço FINAL (depois do melhor cupom de cada uma)
      const priced = offers.map((offer) => {
        const match = bestCoupon(coupons, offer, watch.category);
        return { offer, match, finalPrice: match ? match.finalPrice : offer.price };
      });
      const { offer: best, match, finalPrice } = priced.reduce((a, b) => (b.finalPrice < a.finalPrice ? b : a));

      result.best = {
        ...best,
        finalPrice,
        coupon: match
          ? { id: match.coupon.id, code: match.coupon.code, discount: match.discount, confidence: match.confidence }
          : undefined,
      };

      // média sempre do preço da loja (sem cupom), para cupom passageiro não distorcer
      const avg7d = await this.average(watch.id, 7);
      await this.prisma.pricePoint.create({
        data: {
          watchId: watch.id,
          title: best.title,
          price: best.price,
          url: best.url,
          store: best.store,
          inStock: best.inStock,
          imageUrl: best.imageUrl ?? null,
          finalPrice: match ? match.finalPrice : null,
          couponId: match?.coupon.id ?? null,
          couponConfidence: match?.confidence ?? null,
        },
      });
      await this.touch(watch.id, null);

      const reason = this.reason(watch, finalPrice, avg7d);
      if (reason && (await this.shouldAlert(watch.id, finalPrice))) {
        result.alerted = reason;
        if (notify) {
          await this.telegram.send(this.format(watch, best, finalPrice, match, reason, avg7d));
          await this.prisma.alert.create({
            data: {
              watchId: watch.id,
              price: finalPrice,
              originalPrice: match ? best.price : null,
              couponCode: match ? (match.coupon.code ?? '(via link)') : null,
              url: best.url,
              reason,
            },
          });
        }
      }
    } catch (err) {
      result.error = (err as Error).message;
      this.logger.error(`[${watch.name}] ${result.error}`);
      await this.touch(watch.id, result.error);
    }
    return result;
  }

  private reason(watch: Watch, price: number, avg7d: { avg: number; count: number } | null): string | null {
    const target = watch.targetPrice ? Number(watch.targetPrice) : null;
    if (target != null && price <= target) return `abaixo do seu alvo de ${brl(target)}`;

    // só confia na média com pelo menos 3 coletas anteriores
    if (watch.dropPercent && avg7d && avg7d.count >= 3) {
      const drop = ((avg7d.avg - price) / avg7d.avg) * 100;
      if (drop >= watch.dropPercent) return `${drop.toFixed(0)}% abaixo do preço normal dos últimos 7 dias`;
    }
    return null;
  }

  /** Evita spam: só avisa de novo se o preço cair mais ou se passou o cooldown. */
  private async shouldAlert(watchId: number, price: number): Promise<boolean> {
    const hours = Number(this.config.get('ALERT_COOLDOWN_HOURS') ?? 24);
    const last = await this.prisma.alert.findFirst({
      where: { watchId, sentAt: { gte: new Date(Date.now() - hours * 3_600_000) } },
      orderBy: { price: 'asc' },
    });
    return !last || price < Number(last.price);
  }

  /**
   * Preço "normal" dos últimos dias = MEDIANA (não média): um pico isolado na página da loja
   * (ex.: R$ 7.999 por algumas horas) não infla a referência e não gera alerta falso de queda.
   */
  private async average(watchId: number, days: number) {
    const rows = await this.prisma.pricePoint.findMany({
      where: { watchId, collectedAt: { gte: new Date(Date.now() - days * 86_400_000) } },
      select: { price: true },
    });
    if (!rows.length) return null;
    const sorted = rows.map((r) => Number(r.price)).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return { avg: median, count: sorted.length };
  }

  private touch(id: number, lastError: string | null) {
    return this.prisma.watch.update({ where: { id }, data: { lastCheckedAt: new Date(), lastError } });
  }

  private format(
    watch: Watch,
    best: Offer,
    finalPrice: number,
    match: CouponMatch | null,
    reason: string,
    avg7d: { avg: number } | null,
  ): string {
    const emoji = { GPU: '🎮', SSD: '💾', CPU: '🧠', OTHER: '🔥' }[watch.category];
    const lines: Array<string | null> = [`${emoji} <b>${escapeHtml(watch.name)}</b>`, ''];
    if (match) {
      const code = match.coupon.code ? `<code>${escapeHtml(match.coupon.code)}</code>` : 'pelo link do cupom';
      lines.push(`<s>${brl(best.price)}</s> → <b>${brl(finalPrice)}</b> com cupom ${code}`);
      lines.push(escapeHtml(reason));
      if (match.confidence === 'PROBABLE') lines.push('⚠️ Cupom de regra geral — confira no carrinho');
      if (match.coupon.validUntil) lines.push(`Cupom válido até ${match.coupon.validUntil.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`);
    } else {
      lines.push(`<b>${brl(finalPrice)}</b> — ${escapeHtml(reason)}`);
    }
    lines.push(
      avg7d ? `Preço normal (mediana 7 dias): ${brl(avg7d.avg)}` : null,
      `Loja: ${escapeHtml(best.store)}`,
      `<i>${escapeHtml(best.title.slice(0, 120))}</i>`,
      '',
      `<a href="${escapeHtml(best.url)}">Abrir oferta</a>`,
    );
    return lines.filter((l) => l !== null).join('\n');
  }
}
