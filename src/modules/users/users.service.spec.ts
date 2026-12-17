import { UsersService } from './users.service';

describe('UsersService.update', () => {
  const makeUser = () => ({
    id: 'u1',
    email: 'u@example.com',
    firstName: 'A',
    lastName: 'B',
    isActive: true,
    passwordHash: 'OLD',
  });

  const build = (user: ReturnType<typeof makeUser>) => {
    const repo = {
      findOne: jest.fn().mockResolvedValue(user),
      save: jest.fn(async (u: unknown) => u),
    };
    const pw = { hash: jest.fn().mockResolvedValue('HASHED') };
    return { svc: new UsersService(repo as never, pw as never), repo, pw };
  };

  it('hashea y setea la contraseña cuando se provee', async () => {
    const { svc, pw } = build(makeUser());
    const result = await svc.update('u1', { password: 'nuevaclave' });
    expect(pw.hash).toHaveBeenCalledWith('nuevaclave');
    expect(result.passwordHash).toBe('HASHED');
  });

  it('NO toca la contraseña si no se provee', async () => {
    const { svc, pw } = build(makeUser());
    const result = await svc.update('u1', { firstName: 'Nuevo' });
    expect(pw.hash).not.toHaveBeenCalled();
    expect(result.passwordHash).toBe('OLD');
    expect(result.firstName).toBe('Nuevo');
  });
});
