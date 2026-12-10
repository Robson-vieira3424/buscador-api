import { Module } from '@nestjs/common';
import { CollectorsModule } from '../collectors/collectors.module';
import { CouponsModule } from '../coupons/coupons.module';
import { CouponsController } from './coupons.controller';
import { MonitorController } from './monitor.controller';
import { MonitorService } from './monitor.service';

@Module({
  imports: [CollectorsModule, CouponsModule],
  controllers: [MonitorController, CouponsController],
  providers: [MonitorService],
})
export class MonitorModule {}
