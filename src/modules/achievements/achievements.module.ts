import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { AchievementsController } from './achievements.controller';
import { AchievementsService } from './achievements.service';

@Module({
  imports: [JwtModule, PrismaModule, StorageModule],
  controllers: [AchievementsController],
  providers: [AchievementsService],
})
export class AchievementsModule {}
