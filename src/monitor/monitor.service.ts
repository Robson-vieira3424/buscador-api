import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Watch } from '@prisma/client';
import { Offer } from '../collectors/collector.types';
import { CollectorsService } from '../collectors/collectors.service';
import { escapeHtml, TelegramService } from '../notifier/telegram.service';
import { PrismaService } from '../prisma/prisma.service';

export interface CheckResult {
  watchId: number;
  name: string;
  offers: number;
  best?: Offer;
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
  async runAll(): Promise<CheckResult[]> {
    if (this.running) {
      this.logger.warn('Rodada anterior ainda em andamento, pulando');
      return [];
    }
    this.running = true;
    const results: CheckResult[] = [];
    try {
      const watches = await this.prisma.watch.findMany({ where: { active: true } });
      const delay = Number(this.config.get('DELAY_BETWEEN_REQUESTS_MS') ?? 3000);
      for (const watch of watches) {
        results.push(await this.check(watch));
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

  async check(watch: Watch, opts: { notify?: boolean } = {}): Promise<CheckResult> {
    const notify = opts.notify ?? true;
    const result: CheckResult = { watchId: watch.id, name: watch.name, offers: 0 };
    try {
      const offers = (await this.collectors.collect(watch)).filter((o) => o.inStock);
      result.offers = offers.length;
      if (!offers.length) {
        await this.touch(watch.id, null);
        return result;
      }

      const best = offers.reduce((a, b) => (b.price < a.price ? b : a));
      result.best = best;

      const avg7d = await this.average(watch.id, 7);
      await this.prisma.pricePoint.create({
        data: {
          watchId: watch.id,
          title: best.title,
          price: best.price,
          url: best.url,
          store: best.store,
          inStock: best.inStock,
        },
      });
      await this.touch(watch.id, null);

      const reason = this.reason(watch, best.price, avg7d);
      if (reason && (await this.shouldAlert(watch.id, best.price))) {
        result.alerted = reason;
        if (notify) {
          await this.telegram.send(this.format(watch, best, reason, avg7d));
          await this.prisma.alert.create({
            data: { watchId: watch.id, price: best.price, url: best.url, reason },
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
      if (drop >= watch.dropPercent) return `${drop.toFixed(0)}% abaixo da média de 7 dias`;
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

  private async average(watchId: number, days: number) {
    const agg = await this.prisma.pricePoint.aggregate({
      where: { watchId, collectedAt: { gte: new Date(Date.now() - days * 86_400_000) } },
      _avg: { price: true },
      _count: true,
    });
    if (!agg._count || agg._avg.price == null) return null;
    return { avg: Number(agg._avg.price), count: agg._count };
  }

  private touch(id: number, lastError: string | null) {
    return this.prisma.watch.update({ where: { id }, data: { lastCheckedAt: new Date(), lastError } });
  }

  private format(watch: Watch, best: Offer, reason: string, avg7d: { avg: number } | null): string {
    const emoji = { GPU: '🎮', SSD: '💾', CPU: '🧠', OTHER: '🔥' }[watch.category];
    return [
      `${emoji} <b>${escapeHtml(watch.name)}</b>`,
      '',
      `<b>${brl(best.price)}</b> — ${escapeHtml(reason)}`,
      avg7d ? `Média 7 dias: ${brl(avg7d.avg)}` : null,
      `Loja: ${escapeHtml(best.store)}`,
      `<i>${escapeHtml(best.title.slice(0, 120))}</i>`,
      '',
      `<a href="${escapeHtml(best.url)}">Abrir oferta</a>`,
    ]
      .filter((l) => l !== null)
      .join('\n');
  }
}
