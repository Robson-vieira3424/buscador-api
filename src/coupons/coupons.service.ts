import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Coupon, CouponSource, CouponStatus, Prisma, Watch } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { bestCoupon, CouponMatch, discountFor, normalizeStore } from './coupon-matcher';
import { parseCouponText } from './coupon-rules.parser';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';
import { SelectionResolver } from './selection-resolver.service';

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const DAY = 86_400_000;

export type CouponState = 'PENDING' | 'ACTIVE' | 'EXPIRES_SOON' | 'EXPIRED' | 'IGNORED';

/** Dados novos de um cupom (manual ou descoberto) antes de ir para o banco. */
export interface CouponInput {
  code?: string | null;
  store: string;
  title: string;
  discountType: Prisma.CouponCreateInput['discountType'];
  value: number;
  minPurchase?: number | null;
  maxDiscount?: number | null;
  scope: Prisma.CouponCreateInput['scope'];
  categories?: Prisma.CouponCreateInput['categories'];
  excludes?: string[];
  selectionUrl?: string | null;
  productIds?: string[];
  appliesOnPix?: boolean;
  validUntil?: Date | null;
  status: CouponStatus;
  source: CouponSource;
  sourceUrl?: string | null;
  rawText?: string | null;
}

/**
 * Identidade do cupom para não cadastrar o mesmo duas vezes.
 * Com código: loja + código (o texto em volta varia entre carregamentos da página).
 * Sem código: loja + desconto + título normalizado (ou o link da seleção, se houver).
 */
export function dedupeKey(
  c: Pick<CouponInput, 'store' | 'code' | 'discountType' | 'value' | 'selectionUrl'> & { title?: string | null },
): string {
  const store = normalizeStore(c.store);
  if (c.code) return `${store}|${c.code.toUpperCase()}`;
  const title = (c.title ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 60);
  return [store, c.discountType, Number(c.value), c.selectionUrl ?? title].join('|');
}

export function ruleText(c: Coupon): string {
  const v = Number(c.value);
  const parts = [c.discountType === 'PERCENT' ? `${v}%` : `${brl(v)} OFF`];
  if (c.maxDiscount != null) parts[0] += ` até ${brl(Number(c.maxDiscount))}`;
  if (c.minPurchase != null) parts.push(`mín. ${brl(Number(c.minPurchase))}`);
  if (c.scope === 'SITEWIDE') parts.push('todo o site');
  if (c.scope === 'CATEGORY' && c.categories.length) parts.push(`só ${c.categories.join('/')}`);
  if (c.scope === 'LISTED') parts.push(`${c.productIds.length} produtos selecionados`);
  if (c.scope === 'UNKNOWN') parts.push('produtos selecionados');
  if (c.excludes.length) parts.push(`exceto ${c.excludes.join(', ')}`);
  return parts.join(', ');
}

export function couponState(c: Coupon, now = new Date()): CouponState {
  if (c.status === 'IGNORED') return 'IGNORED';
  if (c.status === 'EXPIRED' || (c.validUntil && c.validUntil.getTime() < now.getTime())) return 'EXPIRED';
  if (c.status === 'PENDING') return 'PENDING';
  if (c.validUntil && c.validUntil.getTime() - now.getTime() < DAY) return 'EXPIRES_SOON';
  return 'ACTIVE';
}

@Injectable()
export class CouponsService {
  private readonly logger = new Logger(CouponsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly selection: SelectionResolver,
  ) {}

  // ---------- leitura ----------

  async list(statuses?: CouponStatus[]) {
    await this.expireOld();
    const coupons = await this.prisma.coupon.findMany({
      where: statuses?.length ? { status: { in: statuses } } : undefined,
      orderBy: [{ status: 'asc' }, { validUntil: 'asc' }, { createdAt: 'desc' }],
    });
    return coupons.map((c) => this.present(c));
  }

  async findOne(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw new NotFoundException(`Cupom ${id} não encontrado`);
    return c;
  }

  /** Cupons que podem entrar no cálculo: ACTIVE e PENDING (PENDING só vale se a lista confirmar). */
  async usable(): Promise<Coupon[]> {
    return this.prisma.coupon.findMany({
      where: {
        status: { in: ['ACTIVE', 'PENDING'] },
        OR: [{ validUntil: null }, { validUntil: { gte: new Date() } }],
      },
    });
  }

  present(c: Coupon) {
    return {
      ...c,
      value: Number(c.value),
      minPurchase: c.minPurchase == null ? null : Number(c.minPurchase),
      maxDiscount: c.maxDiscount == null ? null : Number(c.maxDiscount),
      productCount: c.productIds.length,
      productIds: undefined,
      rule: ruleText(c),
      state: couponState(c),
    };
  }

  // ---------- escrita ----------

  async create(dto: CreateCouponDto) {
    const input = this.fromDto(dto);
    if (input.selectionUrl && !input.productIds?.length) {
      input.productIds = await this.tryResolve(input.selectionUrl);
    }
    const key = dedupeKey(input);
    const existing = await this.prisma.coupon.findUnique({ where: { dedupeKey: key } });
    if (existing) {
      throw new BadRequestException(`Já existe um cupom igual (id ${existing.id}). Use PATCH /coupons/${existing.id}.`);
    }
    const coupon = await this.prisma.coupon.create({
      data: { ...input, dedupeKey: key, selectionCheckedAt: input.productIds?.length ? new Date() : null },
    });
    return this.present(coupon);
  }

  async update(id: number, dto: UpdateCouponDto) {
    const current = await this.findOne(id);
    const data: Prisma.CouponUpdateInput = {};
    if (dto.rule) Object.assign(data, this.rulesToFields(dto.rule));
    const simple = ['code', 'store', 'title', 'discountType', 'value', 'minPurchase', 'maxDiscount', 'scope', 'categories', 'excludes', 'productIds', 'appliesOnPix', 'status'] as const;
    for (const k of simple) if (dto[k] !== undefined) (data as any)[k] = k === 'code' ? dto.code?.toUpperCase() || null : dto[k];
    if (dto.validUntil !== undefined) data.validUntil = this.parseDate(dto.validUntil);
    if (dto.selectionUrl !== undefined && dto.selectionUrl !== current.selectionUrl) {
      data.selectionUrl = dto.selectionUrl;
      data.scope = 'LISTED';
      data.productIds = await this.tryResolve(dto.selectionUrl);
      data.selectionCheckedAt = new Date();
    }
    const coupon = await this.prisma.coupon.update({ where: { id }, data });
    return this.present(coupon);
  }

  async remove(id: number) {
    await this.findOne(id);
    await this.prisma.coupon.delete({ where: { id } });
  }

  async resolveSelection(id: number) {
    const c = await this.findOne(id);
    if (!c.selectionUrl) throw new BadRequestException('Este cupom não tem link de seleção (selectionUrl)');
    const { productIds, pages } = await this.selection.resolve(c.selectionUrl);
    const updated = await this.prisma.coupon.update({
      where: { id },
      data: { productIds, scope: 'LISTED', selectionCheckedAt: new Date() },
    });
    return { ...this.present(updated), pages };
  }

  /**
   * Grava um cupom descoberto. Se já existe (mesmo dedupeKey), só atualiza lastSeenAt
   * e devolve { created: false } — o status que você escolheu (ACTIVE/IGNORED) é mantido.
   */
  async upsertDiscovered(input: CouponInput): Promise<{ coupon: Coupon; created: boolean }> {
    const key = dedupeKey(input);
    const existing = await this.prisma.coupon.findUnique({ where: { dedupeKey: key } });
    if (existing) {
      const coupon = await this.prisma.coupon.update({ where: { id: existing.id }, data: { lastSeenAt: new Date() } });
      return { coupon, created: false };
    }
    if (input.selectionUrl && !input.productIds?.length) {
      input.productIds = await this.tryResolve(input.selectionUrl);
      if (input.productIds.length) input.scope = 'LISTED';
    }
    const coupon = await this.prisma.coupon.create({
      data: { ...input, dedupeKey: key, selectionCheckedAt: input.productIds?.length ? new Date() : null },
    });
    return { coupon, created: true };
  }

  async expireOld(): Promise<number> {
    const { count } = await this.prisma.coupon.updateMany({
      where: { status: { in: ['ACTIVE', 'PENDING'] }, validUntil: { lt: new Date() } },
      data: { status: 'EXPIRED' },
    });
    if (count) this.logger.log(`${count} cupom(ns) vencido(s) marcados como EXPIRED`);
    return count;
  }

  // ---------- cruzamento ----------

  /** Último preço de cada watch ativo cruzado com os cupons — base da seção "com cupom ativo" do front. */
  async activeProducts() {
    await this.expireOld();
    const [coupons, rows] = await Promise.all([this.usable(), this.latestPrices()]);
    const out = [];
    for (const { watch, point } of rows) {
      if (!point || !point.inStock) continue;
      const price = Number(point.price);
      const match = bestCoupon(coupons, { title: point.title, price, url: point.url, store: point.store }, watch.category);
      if (!match) continue;
      out.push(this.productRow(watch, point, match));
    }
    return out.sort((a, b) => b.discount - a.discount);
  }

  /** Para cada watch: o que o cupom faria nele (usado pela notificação de cupom novo). */
  async affectedBy(coupon: Coupon) {
    const rows = await this.latestPrices();
    const out = [];
    for (const { watch, point } of rows) {
      if (!point || !point.inStock) continue;
      const price = Number(point.price);
      const match = bestCoupon([coupon], { title: point.title, price, url: point.url, store: point.store }, watch.category);
      if (match) out.push(this.productRow(watch, point, match));
    }
    return out;
  }

  /** Simula um cupom genérico em todos os watches da loja (para "se valer pra placa..."). */
  async hypothetical(coupon: Coupon) {
    const rows = await this.latestPrices();
    return rows
      .filter(({ point }) => point && point.inStock && normalizeStore(point.store) === normalizeStore(coupon.store))
      .map(({ watch, point }) => {
        const price = Number(point!.price);
        if (coupon.minPurchase != null && price < Number(coupon.minPurchase)) return null;
        const discount = discountFor(coupon, price);
        return { watchId: watch.id, name: watch.name, price, finalPrice: Math.round((price - discount) * 100) / 100, discount };
      })
      .filter((r): r is NonNullable<typeof r> => !!r && r.discount > 0);
  }

  /** Categorias dos produtos que você monitora (watches ativos). */
  async watchedCategories(): Promise<Set<Watch['category']>> {
    const rows = await this.prisma.watch.findMany({ where: { active: true }, select: { category: true }, distinct: ['category'] });
    return new Set(rows.map((r) => r.category));
  }

  async latestPrices() {
    const watches = await this.prisma.watch.findMany({ where: { active: true } });
    return Promise.all(
      watches.map(async (watch) => ({
        watch,
        point: await this.prisma.pricePoint.findFirst({ where: { watchId: watch.id }, orderBy: { collectedAt: 'desc' } }),
      })),
    );
  }

  productRow(watch: Watch, point: { title: string; url: string; store: string; imageUrl: string | null; price: Prisma.Decimal; collectedAt: Date }, match: CouponMatch) {
    const target = watch.targetPrice == null ? null : Number(watch.targetPrice);
    return {
      watchId: watch.id,
      name: watch.name,
      category: watch.category,
      title: point.title,
      url: point.url,
      store: point.store,
      imageUrl: point.imageUrl,
      price: Number(point.price),
      discount: match.discount,
      finalPrice: match.finalPrice,
      targetPrice: target,
      belowTarget: target != null && match.finalPrice <= target,
      confidence: match.confidence,
      coupon: {
        id: match.coupon.id,
        code: match.coupon.code,
        title: match.coupon.title,
        rule: ruleText(match.coupon),
        validUntil: match.coupon.validUntil,
        state: couponState(match.coupon),
        appliesOnPix: match.coupon.appliesOnPix,
        sourceUrl: match.coupon.sourceUrl,
      },
      collectedAt: point.collectedAt,
    };
  }

  // ---------- helpers ----------

  private async tryResolve(url: string): Promise<string[]> {
    try {
      return (await this.selection.resolve(url)).productIds;
    } catch (err) {
      this.logger.warn(`Não consegui ler a seleção ${url}: ${(err as Error).message}`);
      return [];
    }
  }

  private rulesToFields(rule: string) {
    const r = parseCouponText(rule);
    const f: Partial<CouponInput> = { scope: r.scope };
    if (r.discountType) f.discountType = r.discountType;
    if (r.value != null) f.value = r.value;
    if (r.minPurchase != null) f.minPurchase = r.minPurchase;
    if (r.maxDiscount != null) f.maxDiscount = r.maxDiscount;
    if (r.categories.length) f.categories = r.categories;
    if (r.excludes.length) f.excludes = r.excludes;
    if (r.validUntil) f.validUntil = r.validUntil;
    if (r.code) f.code = r.code;
    return f;
  }

  private fromDto(dto: CreateCouponDto): CouponInput {
    const fromRule = dto.rule ? this.rulesToFields(dto.rule) : {};
    const discountType = dto.discountType ?? fromRule.discountType;
    const value = dto.value ?? fromRule.value;
    if (!discountType || value == null) {
      throw new BadRequestException('Informe discountType + value, ou uma "rule" como "10% até R$ 300, mín. R$ 3.000"');
    }
    const productIds = dto.productIds ?? [];
    const scope =
      dto.scope ?? (dto.selectionUrl || productIds.length ? 'LISTED' : fromRule.scope && fromRule.scope !== 'UNKNOWN' ? fromRule.scope : 'UNKNOWN');
    const code = (dto.code ?? fromRule.code ?? '').toUpperCase() || null;
    return {
      code,
      store: normalizeStore(dto.store),
      title: dto.title ?? dto.rule ?? `${code ?? 'Cupom'} ${discountType === 'PERCENT' ? `${value}%` : brl(value)}`,
      discountType,
      value,
      minPurchase: dto.minPurchase ?? fromRule.minPurchase ?? null,
      maxDiscount: dto.maxDiscount ?? fromRule.maxDiscount ?? null,
      scope,
      categories: dto.categories ?? fromRule.categories ?? [],
      excludes: dto.excludes ?? fromRule.excludes ?? [],
      selectionUrl: dto.selectionUrl ?? null,
      productIds,
      appliesOnPix: dto.appliesOnPix ?? true,
      validUntil: dto.validUntil ? this.parseDate(dto.validUntil) : fromRule.validUntil ?? null,
      // cupom que você cadastra já entra valendo
      status: dto.status ?? 'ACTIVE',
      source: 'MANUAL',
      rawText: dto.rule ?? null,
    };
  }

  /** "2026-12-31" vale até 23:59:59 de Brasília. */
  private parseDate(s: string): Date | null {
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T23:59:59-03:00`);
    return new Date(s);
  }
}
