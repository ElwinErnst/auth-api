import { AppAccessReaderService } from './app-access-reader.service';

describe('AppAccessReaderService', () => {
  function makeService(find: jest.Mock) {
    return new AppAccessReaderService({ find } as never);
  }

  it('returns the active clientApp ids for the user in the tenant', async () => {
    const find = jest.fn().mockResolvedValue([
      { clientAppId: 'app-1' },
      { clientAppId: 'app-2' },
    ]);
    const service = makeService(find);

    const ids = await service.listUserAppIds('tenant-1', 'user-1');

    expect(ids).toEqual(['app-1', 'app-2']);
    expect(find).toHaveBeenCalledWith({
      where: { userId: 'user-1', isActive: true, clientApp: { tenantId: 'tenant-1' } },
      relations: { clientApp: true },
      order: { createdAt: 'ASC' },
    });
  });

  it('returns an empty array when the user has no active grant (default-deny)', async () => {
    const service = makeService(jest.fn().mockResolvedValue([]));

    await expect(service.listUserAppIds('tenant-1', 'user-1')).resolves.toEqual(
      [],
    );
  });
});
