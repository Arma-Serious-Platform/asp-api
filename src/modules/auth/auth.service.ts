import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { UsersService } from 'src/modules/users/users.service';
import {
  PERMANENT_BAN_LOGIN_MESSAGE,
  UserRestrictionsService,
} from 'src/modules/users/user-restrictions.service';
import {
  JWT_ACCESS_TOKEN_TYPE,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_DAYS,
  SESSION_TTL_DAYS,
} from './auth.constants';
import { SessionLoginDto } from './dto/session-login.dto';
import { VerifyTwoFactorDto } from './dto/verify-two-factor.dto';
import { TwoFactorService } from './two-factor.service';
import { getRequestIp } from 'src/shared/utils/request-ip';
import { RealtimeService } from 'src/infrastructure/realtime/realtime.service';
import { parseCookieHeader } from 'src/shared/utils/cookies';
import { isJwtRevoked } from './jwt-revocation';
import { AccessRevocationService } from 'src/infrastructure/access-revocation/access-revocation.service';

export type ResolvedAuthUser = {
  userId: string;
  roles: UserRole[];
};

export type ResolvedSessionUser = ResolvedAuthUser & {
  sessionId: string;
  /** When the user logged in to create this session. */
  loggedInAt: Date;
  /** Set when this request extended the session; the cookie must follow. */
  refreshedExpiresAt?: Date;
};

// The sliding expiry moves forward at most this often, so an active session
// is not rewritten (and its cookie not re-sent) on every request.
const SESSION_REFRESH_THRESHOLD_MS = 60 * 60 * 1000;

type HandshakeLike = {
  headers?: {
    authorization?: string;
    cookie?: string;
  };
  auth?: Record<string, unknown>;
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: UsersService,
    private readonly twoFactorService: TwoFactorService,
    private readonly userRestrictionsService: UserRestrictionsService,
    private readonly realtime: RealtimeService,
    private readonly accessRevocation: AccessRevocationService,
  ) {}

  // UserSession.id is the raw session cookie value, so it must never leave the
  // server. Clients get this one-way derivative to list and revoke sessions.
  private toPublicSessionId(sessionId: string) {
    return createHash('sha256').update(sessionId).digest('base64url');
  }

  private getSessionExpiresAt(createdAt: Date) {
    const ttlMs = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
    const maxAgeMs = SESSION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    const slidingExpiresAt = new Date(Date.now() + ttlMs);

    if (SESSION_MAX_AGE_DAYS === 0) {
      return slidingExpiresAt;
    }

    const maxExpiresAt = new Date(createdAt.getTime() + maxAgeMs);

    return slidingExpiresAt < maxExpiresAt ? slidingExpiresAt : maxExpiresAt;
  }

  private getBaseCookieOptions() {
    const options: {
      httpOnly: true;
      secure: boolean;
      sameSite: 'lax';
      path: string;
      domain?: string;
    } = {
      httpOnly: true,
      // Secure by default. NODE_ENV is not set in the Docker image, so it cannot
      // be relied on; plain-HTTP setups opt out with SESSION_COOKIE_SECURE=false.
      secure: process.env.SESSION_COOKIE_SECURE !== 'false',
      sameSite: 'lax',
      path: '/',
    };

    const domain = process.env.SESSION_COOKIE_DOMAIN?.trim();

    if (domain) {
      options.domain = domain;
    }

    return options;
  }

  private getCookieOptions(expiresAt: Date) {
    return {
      ...this.getBaseCookieOptions(),
      expires: expiresAt,
    };
  }

  private parseDevice(userAgent?: string, device?: string) {
    if (device?.trim()) {
      return device.trim();
    }

    if (!userAgent?.trim()) {
      return undefined;
    }

    return userAgent.slice(0, 255);
  }

  async createSession(userId: string, req: Request, device?: string) {
    const now = new Date();
    const expiresAt = this.getSessionExpiresAt(now);
    const ip = getRequestIp(req);
    const userAgent = req.headers['user-agent'];

    return await this.prisma.userSession.create({
      data: {
        userId,
        ip,
        userAgent,
        device: this.parseDevice(userAgent, device),
        expiresAt,
        lastActiveAt: now,
      },
    });
  }

  setSessionCookie(res: Response, sessionId: string, expiresAt: Date) {
    const baseOptions = this.getBaseCookieOptions();

    res.clearCookie(SESSION_COOKIE_NAME, {
      ...baseOptions,
      path: '/api',
    });
    res.clearCookie(SESSION_COOKIE_NAME, baseOptions);
    res.cookie(
      SESSION_COOKIE_NAME,
      sessionId,
      this.getCookieOptions(expiresAt),
    );
  }

  clearSessionCookie(res: Response) {
    const baseOptions = this.getBaseCookieOptions();

    res.clearCookie(SESSION_COOKIE_NAME, {
      ...baseOptions,
      path: '/api',
    });
    res.clearCookie(SESSION_COOKIE_NAME, baseOptions);
  }

  // A login replaces the one already in this browser: once its cookie is
  // overwritten that session is unreachable, so it ends together with the
  // apps signed in through it instead of lingering in the sessions list.
  private async endReplacedSession(req: Request, newSessionId: string) {
    const previousSessionId = req.cookies?.[SESSION_COOKIE_NAME] as
      | string
      | undefined;

    if (!previousSessionId || previousSessionId === newSessionId) {
      return;
    }

    const { count } = await this.prisma.userSession.updateMany({
      where: { id: previousSessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    if (count) {
      this.realtime.disconnectSession(previousSessionId);
      await this.accessRevocation.publish({
        type: 'session',
        sessionId: previousSessionId,
      });
    }
  }

  async sessionLogin(dto: SessionLoginDto, req: Request, res: Response) {
    const user = await this.usersService.authenticateLoginUser(
      dto,
      getRequestIp(req),
    );

    if (await this.twoFactorService.isTwoFactorEnabled(user.id)) {
      const twoFactorToken = await this.twoFactorService.createLoginToken(
        user.id,
      );

      return {
        requiresTwoFactor: true,
        twoFactorToken,
      };
    }

    const session = await this.createSession(user.id, req, dto.device);
    this.setSessionCookie(res, session.id, session.expiresAt);
    await this.endReplacedSession(req, session.id);

    const me = await this.usersService.me(user.id);

    return { user: me };
  }

  async verifySessionTwoFactor(
    dto: VerifyTwoFactorDto,
    req: Request,
    res: Response,
  ) {
    const userId = await this.twoFactorService.verifyLoginToken(
      dto.twoFactorToken,
    );
    const verified = await this.twoFactorService.verifyUserCodeOrRecovery(
      userId,
      dto.code,
      dto.recoveryCode,
    );

    if (!verified) {
      throw new UnauthorizedException('Invalid authentication code');
    }

    const restrictions =
      await this.userRestrictionsService.getUserRestrictions(userId);

    if (!restrictions) {
      throw new UnauthorizedException('Invalid authentication code');
    }

    if (this.userRestrictionsService.isPermanentBan(restrictions)) {
      throw new UnauthorizedException(PERMANENT_BAN_LOGIN_MESSAGE);
    }

    const session = await this.createSession(userId, req, dto.device);
    this.setSessionCookie(res, session.id, session.expiresAt);
    await this.endReplacedSession(req, session.id);

    const me = await this.usersService.me(userId);

    return { user: me };
  }

  async sessionLogout(req: Request, res: Response) {
    const sessionId = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;

    if (sessionId) {
      await this.prisma.userSession.updateMany({
        where: {
          id: sessionId,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });
      this.realtime.disconnectSession(sessionId);
      await this.accessRevocation.publish({ type: 'session', sessionId });
    }

    this.clearSessionCookie(res);

    return { message: 'Logged out successfully' };
  }

  private async resolveUserFromJwt(
    token: string,
  ): Promise<ResolvedAuthUser | null> {
    try {
      const { userId, tokenType, iat } = await this.jwtService.verifyAsync<{
        userId: string;
        tokenType?: string;
        iat?: number;
      }>(token, { secret: process.env.JWT_SECRET });

      if (!userId || tokenType !== JWT_ACCESS_TOKEN_TYPE) {
        return null;
      }

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          roles: true,
          status: true,
          bannedUntil: true,
          tokensValidAfter: true,
        },
      });

      if (
        !user ||
        this.userRestrictionsService.isPermanentBan(user) ||
        isJwtRevoked(iat, user.tokensValidAfter)
      ) {
        return null;
      }

      return {
        userId: user.id,
        roles: user.roles,
      };
    } catch {
      return null;
    }
  }

  /**
   * The live session behind a cookie value. `touch: false` checks without
   * counting as activity: an app using its tokens must not keep the browser
   * session alive.
   */
  async resolveUserFromSession(
    sessionId: string,
    { touch = true }: { touch?: boolean } = {},
  ): Promise<ResolvedSessionUser | null> {
    const session = await this.prisma.userSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
        lastActiveAt: true,
        user: {
          select: {
            id: true,
            roles: true,
            status: true,
            bannedUntil: true,
          },
        },
      },
    });

    if (
      !session ||
      session.revokedAt ||
      session.expiresAt < new Date() ||
      this.userRestrictionsService.isPermanentBan(session.user)
    ) {
      return null;
    }

    const nextExpiresAt = this.getSessionExpiresAt(session.createdAt);
    const now = new Date();

    let refreshedExpiresAt: Date | undefined;

    if (
      touch &&
      nextExpiresAt.getTime() - session.expiresAt.getTime() >
        SESSION_REFRESH_THRESHOLD_MS
    ) {
      refreshedExpiresAt = nextExpiresAt;
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: {
          expiresAt: nextExpiresAt,
          lastActiveAt: now,
        },
      });
    } else if (
      touch &&
      session.lastActiveAt < new Date(now.getTime() - 60_000)
    ) {
      await this.prisma.userSession.update({
        where: { id: session.id },
        data: { lastActiveAt: now },
      });
    }

    return {
      userId: session.user.id,
      roles: session.user.roles,
      sessionId: session.id,
      loggedInAt: session.createdAt,
      refreshedExpiresAt,
    };
  }

  /**
   * `res` lets a cookie session that this request extended re-send its
   * cookie with the new expiry; otherwise the browser drops the cookie at the
   * expiry it got on login, while the session itself is still alive.
   */
  async resolveRequestUser(
    req: Request,
    res?: Response,
  ): Promise<ResolvedAuthUser | null> {
    const authHeader = req.headers.authorization;

    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const jwtUser = await this.resolveUserFromJwt(token);
      if (jwtUser) {
        return jwtUser;
      }
    }

    const sessionId = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (sessionId) {
      const sessionUser = await this.resolveUserFromSession(sessionId);

      if (sessionUser?.refreshedExpiresAt && res && !res.headersSent) {
        this.setSessionCookie(res, sessionId, sessionUser.refreshedExpiresAt);
      }

      return sessionUser;
    }

    return null;
  }

  async resolveHandshakeUser(
    handshake: HandshakeLike,
  ): Promise<ResolvedAuthUser | null> {
    const authHeader = handshake.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const jwtUser = await this.resolveUserFromJwt(
        authHeader.slice('Bearer '.length).trim(),
      );
      if (jwtUser) {
        return jwtUser;
      }
    }

    const authToken = handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.length > 0) {
      const jwtUser = await this.resolveUserFromJwt(authToken);
      if (jwtUser) {
        return jwtUser;
      }
    }

    const cookies = parseCookieHeader(handshake.headers?.cookie);
    const sessionId = cookies[SESSION_COOKIE_NAME];
    if (sessionId) {
      return this.resolveUserFromSession(sessionId);
    }

    return null;
  }

  async getSessionUser(req: Request) {
    const authUser = await this.resolveRequestUser(req);
    if (!authUser) {
      throw new UnauthorizedException('Not authenticated');
    }

    return this.usersService.me(authUser.userId);
  }

  async getActiveSessions(userId: string, req: Request) {
    const currentSessionId = req.cookies?.[SESSION_COOKIE_NAME] as
      | string
      | undefined;

    const sessions = await this.prisma.userSession.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: {
          gte: new Date(),
        },
      },
      select: {
        id: true,
        ip: true,
        userAgent: true,
        device: true,
        location: true,
        expiresAt: true,
        lastActiveAt: true,
        createdAt: true,
      },
      orderBy: {
        lastActiveAt: 'desc',
      },
    });

    return sessions.map((session) => ({
      ...session,
      id: this.toPublicSessionId(session.id),
      isCurrent: currentSessionId === session.id,
    }));
  }

  async revokeSessionById(
    userId: string,
    publicSessionId: string,
    req: Request,
    res: Response,
  ) {
    const userSessions = await this.prisma.userSession.findMany({
      where: {
        userId,
        expiresAt: {
          gte: new Date(),
        },
      },
      select: {
        id: true,
        revokedAt: true,
      },
    });

    const session = userSessions.find(
      (item) => this.toPublicSessionId(item.id) === publicSessionId,
    );

    if (!session) {
      throw new NotFoundException('Session not found');
    }

    if (session.revokedAt) {
      throw new ForbiddenException('Session is already revoked');
    }

    await this.prisma.userSession.update({
      where: { id: session.id },
      data: {
        revokedAt: new Date(),
      },
    });
    this.realtime.disconnectSession(session.id);
    await this.accessRevocation.publish({
      type: 'session',
      sessionId: session.id,
    });

    const currentSessionId = req.cookies?.[SESSION_COOKIE_NAME] as
      | string
      | undefined;
    if (currentSessionId === session.id) {
      this.clearSessionCookie(res);
    }

    return { message: 'Session revoked successfully' };
  }
}
