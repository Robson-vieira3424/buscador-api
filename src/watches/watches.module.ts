import { Module } from '@nestjs/common';
import { CouponsModule } from '../coupons/coupons.module';
import { WatchesController } from './watches.controller';
import { WatchesService } from './watches.service';

@Module({
  imports: [CouponsModule],
  controllers: [WatchesController],
  providers: [WatchesService],
})
export class WatchesModule {}
