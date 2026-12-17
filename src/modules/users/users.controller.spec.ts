import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UsersController } from './users.controller';

describe('UsersController.findByEmail', () => {
  const build = (findByEmail: jest.Mock) =>
    new UsersController({ findByEmail } as never, {} as never);

  it('devuelve el usuario (sin passwordHash) para un email exacto', async () => {
    const findByEmail = jest.fn().mockResolvedValue({
      id: 'u1',
      email: 'jonny@example.com',
      firstName: 'Jonny',
      lastName: 'Amaral',
      isActive: true,
      passwordHash: 'secreto',
    });

    const result = await build(findByEmail).findByEmail('jonny@example.com');

    expect(result).toEqual({
      id: 'u1',
      email: 'jonny@example.com',
      firstName: 'Jonny',
      lastName: 'Amaral',
      isActive: true,
    });
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('exige el query param "email" (400 si falta o está vacío)', async () => {
    const ctrl = build(jest.fn());
    await expect(ctrl.findByEmail(undefined)).rejects.toThrow(BadRequestException);
    await expect(ctrl.findByEmail('   ')).rejects.toThrow(BadRequestException);
  });

  it('404 si el email no existe', async () => {
    const ctrl = build(jest.fn().mockResolvedValue(null));
    await expect(ctrl.findByEmail('nadie@example.com')).rejects.toThrow(
      NotFoundException,
    );
  });
});
