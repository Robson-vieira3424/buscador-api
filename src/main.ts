import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // CORS para o painel (front). Ex.: CORS_ORIGIN=http://localhost:5173,https://promo.seudominio.com
  const origins = process.env.CORS_ORIGIN?.split(',').map((o) => o.trim()).filter(Boolean);
  app.enableCors({ origin: origins?.length ? origins : true, allowedHeaders: ['Content-Type', 'x-api-key'] });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3010);
  await app.listen(port);
  Logger.log(`promo-watch rodando na porta ${port}`, 'Bootstrap');
}
bootstrap();
