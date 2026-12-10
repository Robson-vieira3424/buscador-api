import { Injectable, NotFoundException } from '@nestjs/common';
import { bestCoupon } from '../coupons/coupon-matcher';
import { couponState, CouponsService, ruleText } from '../coupons/coupons.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWatchDto, UpdateWatchDto } from './dto/watch.dto';

@Injectable()
export class WatchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coupons: CouponsService,
  ) {}

  /**
   * Lista para o painel: cada watch com o último preço coletado, o melhor cupom
   * aplicável agora e quanto falta para o alvo.
   */
  async summary() {
    const [watches, coupons] = await Promise.all([
      this.prisma.watch.findMany({ orderBy: [{ category: 'asc' }, { name: 'asc' }] }),
      this.coupons.usable(),
    ]);
    return Promise.all(
      watches.map(async (w) => {
        const last = await this.prisma.pricePoint.findFirst({ where: { watchId: w.id }, orderBy: { collectedAt: 'desc' } });
        const target = w.targetPrice == null ? null : Number(w.targetPrice);
        const price = last ? Number(last.price) : null;
        const match =
          last && last.inStock ? bestCoupon(coupons, { title: last.title, price: price!, url: last.url, store: last.store }, w.category) : null;
        const finalPrice = match ? match.finalPrice : price;
        return {
          ...w,
          targetPrice: target,
          last: last
            ? {
                title: last.title,
                url: last.url,
                store: last.store,
                imageUrl: last.imageUrl,
                inStock: last.inStock,
                price,
                collectedAt: last.collectedAt,
              }
            : null,
          finalPrice,
          coupon: match
            ? {
                id: match.coupon.id,
                code: match.coupon.code,
                rule: ruleText(match.coupon),
                discount: match.discount,
                confidence: match.confidence,
                validUntil: match.coupon.validUntil,
                state: couponState(match.coupon),
              }
            : null,
          gapToTarget: target != null && finalPrice != null ? Math.round((finalPrice - target) * 100) / 100 : null,
          belowTarget: target != null && finalPrice != null && finalPrice <= target,
        };
      }),
    );
  }

  create(dto: CreateWatchDto) {
    return this.prisma.watch.create({ data: dto });
  }

  findAll() {
    return this.prisma.watch.findMany({ orderBy: [{ category: 'asc' }, { name: 'asc' }] });
  }

  async findOne(id: number) {
    const watch = await this.prisma.watch.findUnique({ where: { id } });
    if (!watch) throw new NotFoundException(`Watch ${id} não encontrado`);
    return watch;
  }

  async update(id: number, dto: UpdateWatchDto) {
    await this.findOne(id);
    return this.prisma.watch.update({ where: { id }, data: dto });
  }

  async remove(id: number) {
    await this.findOne(id);
    await this.prisma.watch.delete({ where: { id } });
  }

  /** Histórico do menor preço por coleta (útil para gráfico depois). */
  async history(id: number, days = 30) {
    await this.findOne(id);
    const since = new Date(Date.now() - days * 86_400_000);
    return this.prisma.pricePoint.findMany({
      where: { watchId: id, collectedAt: { gte: since } },
      orderBy: { collectedAt: 'asc' },
      select: {
        price: true,
        finalPrice: true,
        couponConfidence: true,
        coupon: { select: { id: true, code: true } },
        title: true,
        store: true,
        url: true,
        inStock: true,
        imageUrl: true,
        collectedAt: true,
      },
    });
  }

  alerts(id: number) {
    return this.prisma.alert.findMany({ where: { watchId: id }, orderBy: { sentAt: 'desc' }, take: 50 });
  }
}
