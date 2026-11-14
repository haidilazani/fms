import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { config } from './config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: process.env.FMS_VERBOSE ? ['log', 'warn', 'error'] : ['warn', 'error'] });
  app.set('trust proxy', 'loopback');          // the Next.js server proxies /api on localhost
  app.disable('x-powered-by');
  app.use(cookieParser());
  app.use((_req: any, res: any, next: () => void) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('cache-control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: '2mb' });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  await app.listen(config.port, '127.0.0.1');
  console.log(`API listening on http://127.0.0.1:${config.port}/api (health: /api/health)`);
}
bootstrap();
