import { Module } from "@nestjs/common";
import { PrismaModule } from "src/infrastructure/prisma/prisma.module";
import { StorageModule } from "src/infrastructure/storage/storage.module";
import { MissionCommentsService } from "./mission-comments.service";
import { MissionCommentsController } from "./mission-comments.controller";
import { MissionCommentsGateway } from "./mission-comments.gateway";
import { JwtModule } from "@nestjs/jwt";
import { UsersModule } from "../users/users.module";

import { NotificationsModule } from "../notifications/notifications.module";

@Module({
  imports: [PrismaModule, StorageModule, JwtModule, UsersModule, NotificationsModule],
  providers: [MissionCommentsService, MissionCommentsGateway],
  controllers: [MissionCommentsController],
  exports: [MissionCommentsService, MissionCommentsGateway],
})
export class MissionCommentsModule {}
