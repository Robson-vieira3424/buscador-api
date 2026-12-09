import { Module } from '@nestjs/common';
import { CollectorsModule } from '../collectors/collectors.module';
import { MonitorController } from './monitor.controller';
import { MonitorService } from './monitor.service';

@Module({
  imports: [CollectorsModule],
  controllers: [MonitorController],
  providers: [MonitorService],
})
export class MonitorModule {}
