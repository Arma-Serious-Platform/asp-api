import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { BotsModule } from 'src/infrastructure/bots/bots.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';

@Module({
  imports: [PrismaModule, StorageModule, JwtModule, BotsModule, NotificationsModule],
  controllers: [NewsController],
  providers: [NewsService],
  exports: [NewsService],
})
export class NewsModule {}
