import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { SpecializationsController } from './specializations.controller';
import { SpecializationsService } from './specializations.service';

@Module({
  imports: [JwtModule, PrismaModule, StorageModule],
  controllers: [SpecializationsController],
  providers: [SpecializationsService],
})
export class SpecializationsModule {}
