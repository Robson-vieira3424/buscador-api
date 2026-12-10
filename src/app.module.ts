import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiKeyGuard, Public } from './auth/api-key.guard';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { CollectorsModule } from './collectors/collectors.module';
import { MonitorModule } from './monitor/monitor.module';
import { NotifierModule } from './notifier/notifier.module';
import { PrismaModule } from './prisma/prisma.module';
import { WatchesModule } from './watches/watches.module';

@Controller()
class HealthController {
  /** Aberta: para testar se a API está no ar (Cloudflare, Vercel, monitoramento). */
  @Public()
  @Get('health')
  health() {
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ApiKeyGuard }],
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    NotifierModule,
    CollectorsModule,
    WatchesModule,
    MonitorModule,
  ],
})
export class AppModule {}
