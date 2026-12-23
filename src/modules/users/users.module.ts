import { Module, forwardRef } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { UsersHistoryService } from './users-history.service';
import { UsersBanExpirationService } from './users-ban-expiration.service';
import { UserRestrictionsService } from './user-restrictions.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { OcapStatsModule } from 'src/infrastructure/ocap-stats/ocap-stats.module';

@Module({
  imports: [
    ConfigModule.forRoot(),
    PrismaModule,
    StorageModule,
    OcapStatsModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET,
      signOptions: { expiresIn: '3d' },
    }),
    forwardRef(() => NotificationsModule),
  ],
  controllers: [UsersController],
  providers: [
    UsersService,
    UsersHistoryService,
    UsersBanExpirationService,
    UserRestrictionsService,
  ],
  exports: [UsersService, UsersHistoryService, UserRestrictionsService],
})
export class UsersModule {}
