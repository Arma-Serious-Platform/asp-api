import { Module } from "@nestjs/common";
import { PrismaModule } from "src/infrastructure/prisma/prisma.module";
import { StorageModule } from "src/infrastructure/storage/storage.module";
import { HeadquartersService } from "./headquarters.service";
import { HeadquartersController } from "./headquarters.controller";
import { HeadquartersGateway } from "./headquarters.gateway";
import { UsersModule } from "../users/users.module";

import { NotificationsModule } from "../notifications/notifications.module";

@Module({
  imports: [PrismaModule, StorageModule, UsersModule, NotificationsModule],
  providers: [HeadquartersService, HeadquartersGateway],
  controllers: [HeadquartersController],
  exports: [HeadquartersService, HeadquartersGateway],
})
export class HeadquartersModule {}
