import { Controller, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { TelegramService } from '../notifier/telegram.service';
import { PrismaService } from '../prisma/prisma.service';
import { MonitorService } from './monitor.service';
import { NotFoundException } from '@nestjs/common';

@Controller('monitor')
export class MonitorController {
  constructor(
    private readonly monitor: MonitorService,
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
  ) {}

  /** Roda todos os watches agora, sem esperar o intervalo. */
  @Post('run')
  runAll() {
    return this.monitor.runAll();
  }

  /** Testa um watch. Use ?notify=false para ver o resultado sem mandar mensagem. */
  @Post('run/:id')
  async runOne(@Param('id', ParseIntPipe) id: number, @Query('notify') notify?: string) {
    const watch = await this.prisma.watch.findUnique({ where: { id } });
    if (!watch) throw new NotFoundException();
    return this.monitor.check(watch, { notify: notify !== 'false' });
  }

  @Post('test-telegram')
  async testTelegram() {
    await this.telegram.send('✅ <b>promo-watch</b> conectado! Os alertas vão chegar aqui.');
    return { ok: true };
  }
}
