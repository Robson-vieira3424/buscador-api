import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWatchDto, UpdateWatchDto } from './dto/watch.dto';

@Injectable()
export class WatchesService {
  constructor(private readonly prisma: PrismaService) {}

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
      select: { price: true, title: true, store: true, url: true, inStock: true, collectedAt: true },
    });
  }

  alerts(id: number) {
    return this.prisma.alert.findMany({ where: { watchId: id }, orderBy: { sentAt: 'desc' }, take: 50 });
  }
}
