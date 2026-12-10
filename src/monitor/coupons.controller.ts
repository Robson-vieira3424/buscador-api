import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CouponStatus } from '@prisma/client';
import { CouponDiscoveryService } from '../coupons/coupon-discovery.service';
import { CouponsService } from '../coupons/coupons.service';
import { CreateCouponDto, UpdateCouponDto } from '../coupons/dto/coupon.dto';
import { MonitorService } from './monitor.service';

const STATUSES: CouponStatus[] = ['PENDING', 'ACTIVE', 'IGNORED', 'EXPIRED'];

/**
 * Fica no MonitorModule porque, ao criar/ativar um cupom, dispara uma nova checagem
 * dos produtos daquela loja (sem esperar o próximo intervalo).
 */
@Controller('coupons')
export class CouponsController {
  private readonly logger = new Logger(CouponsController.name);

  constructor(
    private readonly coupons: CouponsService,
    private readonly discovery: CouponDiscoveryService,
    private readonly monitor: MonitorService,
  ) {}

  /** GET /coupons?status=ACTIVE,PENDING */
  @Get()
  list(@Query('status') status?: string) {
    const statuses = status
      ?.split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is CouponStatus => STATUSES.includes(s as CouponStatus));
    return this.coupons.list(statuses);
  }

  /** Produtos monitorados que têm cupom aplicável agora, com preço final. Ordenado pelo maior desconto. */
  @Get('active-products')
  activeProducts() {
    return this.coupons.activeProducts();
  }

  @Get('sources')
  sources() {
    return this.discovery.sources();
  }

  /** Roda a descoberta agora. ?dryRun=true só mostra o que foi lido, sem gravar. ?source=kabum para uma fonte só. */
  @Post('discover')
  discover(@Query('dryRun') dryRun?: string, @Query('source') source?: string) {
    return this.discovery.discover({ dryRun: dryRun === 'true', only: source });
  }

  @Post()
  async create(@Body() dto: CreateCouponDto) {
    const coupon = await this.coupons.create(dto);
    if (coupon.status === 'ACTIVE') this.recheck(coupon.store);
    return coupon;
  }

  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return this.coupons.present(await this.coupons.findOne(id));
  }

  /** O que esse cupom faz nos seus produtos: onde vale (affected) e o "se valer" (hypothetical). */
  @Get(':id/affected')
  async affected(@Param('id', ParseIntPipe) id: number) {
    const coupon = await this.coupons.findOne(id);
    const [affected, hypothetical] = await Promise.all([this.coupons.affectedBy(coupon), this.coupons.hypothetical(coupon)]);
    return { affected, hypothetical };
  }

  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCouponDto) {
    const coupon = await this.coupons.update(id, dto);
    if (coupon.status === 'ACTIVE') this.recheck(coupon.store);
    return coupon;
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.coupons.remove(id);
  }

  /** Relê a página de produtos selecionados do cupom. */
  @Post(':id/resolve-selection')
  resolveSelection(@Param('id', ParseIntPipe) id: number) {
    return this.coupons.resolveSelection(id);
  }

  /** Checa de novo os produtos da loja em segundo plano (pode levar alguns segundos por produto). */
  private recheck(store: string) {
    this.monitor
      .runAll({ store })
      .then((r) => this.logger.log(`Rechecagem após cupom (${store}): ${r.length} itens`))
      .catch((err) => this.logger.error(`Rechecagem falhou: ${err.message}`));
  }
}
