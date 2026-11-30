import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles } from 'src/shared/decorators/roles.decorator';
import { AuthService } from 'src/modules/auth/auth.service';
import { hasAnyRole } from 'src/shared/utils/user-roles';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const roles = this.reflector.get(Roles, context.getHandler());
    const http = context.switchToHttp();
    const request = http.getRequest();

    const authUser = await this.authService.resolveRequestUser(
      request,
      http.getResponse(),
    );

    if (!authUser) {
      throw new UnauthorizedException('Authentication required');
    }

    request.userId = authUser.userId;
    request.roles = authUser.roles;

    return !roles || !roles.length || hasAnyRole(authUser.roles, roles);
  }
}
