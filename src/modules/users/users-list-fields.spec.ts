import { Prisma, UserRole } from '@prisma/client';
import { UsersService } from './users.service';

// These pull in ESM-only packages that jest cannot load here.
jest.mock('src/infrastructure/storage/storage.service', () => ({
  StorageService: class {},
}));
jest.mock('src/modules/auth/two-factor.service', () => ({
  TwoFactorService: class {},
}));

// Every User column that GET /users may return. A new column fails this test
// until it is either added here on purpose or omitted in findAll.
const PUBLIC_FIELDS = [
  'id',
  'avatarId',
  'avatarUrl',
  'nickname',
  'status',
  'roles',
  'squadRole',
  'bannedUntil',
  'isMuted',
  'isEmailVerified',
  'telegramUrl',
  'discordUrl',
  'youtubeUrl',
  'twitchUrl',
  'tiktokUrl',
  'createdAt',
  'updatedAt',
];

describe('UsersService.findAll returned fields', () => {
  const prisma = {
    user: { findMany: jest.fn(), count: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([[], 0]),
  };
  // findAll only uses prisma, so the other constructor dependencies are skipped.
  const service = Object.assign(
    Object.create(UsersService.prototype) as object,
    { prisma },
  ) as unknown as UsersService;

  async function returnedColumns(roles: UserRole[]) {
    prisma.user.findMany.mockClear();
    await service.findAll({}, roles);

    const [[{ omit }]] = prisma.user.findMany.mock.calls as [
      [{ omit: Record<string, boolean> }],
    ];
    const model = Prisma.dmmf.datamodel.models.find(
      ({ name }) => name === 'User',
    )!;

    return model.fields
      .filter(({ kind }) => kind !== 'object')
      .map(({ name }) => name)
      .filter((name) => !omit[name])
      .sort();
  }

  it('gives players only public fields', async () => {
    expect(await returnedColumns([UserRole.USER])).toEqual(
      [...PUBLIC_FIELDS].sort(),
    );
  });

  it.each([UserRole.OWNER, UserRole.SERVER_ADMIN])(
    'adds only steamId for %s',
    async (role) => {
      expect(await returnedColumns([role])).toEqual(
        [...PUBLIC_FIELDS, 'steamId'].sort(),
      );
    },
  );
});
