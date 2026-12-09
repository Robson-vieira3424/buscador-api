import { Module } from '@nestjs/common';
import { CollectorsService } from './collectors.service';
import { MercadoLivreCollector } from './mercadolivre.collector';
import { ProductPageCollector } from './product-page.collector';

@Module({
  providers: [CollectorsService, ProductPageCollector, MercadoLivreCollector],
  exports: [CollectorsService],
})
export class CollectorsModule {}
