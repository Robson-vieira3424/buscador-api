import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { CollectorsModule } from './collectors/collectors.module';
import { MonitorModule } from './monitor/monitor.module';
import { NotifierModule } from './notifier/notifier.module';
import { PrismaModule } from './prisma/prisma.module';
import { WatchesModule } from './watches/watches.module';

@Module({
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
