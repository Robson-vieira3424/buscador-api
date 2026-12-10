import { Module } from '@nestjs/common';
import { CouponDiscoveryService } from './coupon-discovery.service';
import { CouponsService } from './coupons.service';
import { SelectionResolver } from './selection-resolver.service';

@Module({
  providers: [CouponsService, SelectionResolver, CouponDiscoveryService],
  exports: [CouponsService, CouponDiscoveryService],
})
export class CouponsModule {}
