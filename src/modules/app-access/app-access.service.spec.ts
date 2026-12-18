import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';

import { AppAccessService } from './app-access.service';
import { AppMembership } from './entities/app-membership.entity';
import { IntegrationsService } from '../integrations/integrations.service';
import { MembershipsService } from '../memberships/memberships.service';

const TENANT = 'tenant-1';
const APP = 'app-1';
const USER = 'user-1';
const ADMIN = 'admin-1';

type RepoMock = {
  findOne: jest.Mock;
  find: jest.Mock;
  save: jest.Mock;
  create: jest.Mock;
};

function makeService(opts: {
  existing?: Partial<AppMembership> | null;
  found?: Partial<AppMembership>[];
  isMember?: boolean;
  appInTenant?: boolean;
}) {
  const repo: RepoMock = {
    findOne: jest.fn().mockResolvedValue(opts.existing ?? null),
    find: jest.fn().mockResolvedValue(opts.found ?? []),
    save: jest.fn().mockImplementation((m) => Promise.resolve(m)),
    create: jest.fn().mockImplementation((m) => m),
  };
  const integrations = {
    assertClientAppInTenant: jest
      .fn()
      .mockImplementation(() =>
        opts.appInTenant === false
          ? Promise.reject(new NotFoundException('Client app not found'))
          : Promise.resolve({ id: APP, tenantId: TENANT }),
      ),
  } as unknown as IntegrationsService;
  const memberships = {
    findActiveMembership: jest
      .fn()
      .mockResolvedValue(
        opts.isMember === false ? null : { userId: USER, tenantId: TENANT },
      ),
  } as unknown as MembershipsService;

  const service = new AppAccessService(
    repo as unknown as Repository<AppMembership>,
    integrations,
    memberships,
  );
  return { service, repo, integrations, memberships };
}

describe('AppAccessService', () => {
  describe('grant', () => {
    it('creates access for an active tenant member (default-deny: no prior row)', async () => {
      const { service, repo } = makeService({ existing: null });

      await service.grant(TENANT, APP, USER, ADMIN);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          clientAppId: APP,
          userId: USER,
          isActive: true,
          grantedByUserId: ADMIN,
        }),
      );
      expect(repo.save).toHaveBeenCalled();
    });

    it('rejects granting to a user who is not an active member of the tenant', async () => {
      const { service, repo } = makeService({ isMember: false });

      await expect(service.grant(TENANT, APP, USER, ADMIN)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('propagates 404 when the app does not belong to the tenant (no BOLA)', async () => {
      const { service, repo } = makeService({ appInTenant: false });

      await expect(service.grant(TENANT, APP, USER, ADMIN)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('is idempotent: reactivates a previously revoked row instead of duplicating', async () => {
      const { service, repo } = makeService({
        existing: { id: 'am1', clientAppId: APP, userId: USER, isActive: false },
      });

      await service.grant(TENANT, APP, USER, ADMIN);

      expect(repo.create).not.toHaveBeenCalled();
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'am1', isActive: true, grantedByUserId: ADMIN }),
      );
    });

    it('conflicts when access is already active', async () => {
      const { service } = makeService({
        existing: { id: 'am1', clientAppId: APP, userId: USER, isActive: true },
      });

      await expect(service.grant(TENANT, APP, USER, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('revoke', () => {
    it('soft-revokes an active grant (is_active=false), keeping the row', async () => {
      const { service, repo } = makeService({
        existing: { id: 'am1', clientAppId: APP, userId: USER, isActive: true },
      });

      await service.revoke(TENANT, APP, USER);

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'am1', isActive: false }),
      );
    });

    it('returns 404 when there is no active access to revoke', async () => {
      const { service, repo } = makeService({ existing: null });

      await expect(service.revoke(TENANT, APP, USER)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('listAppMembers', () => {
    it('validates the app belongs to the tenant and lists active members', async () => {
      const { service, repo, integrations } = makeService({
        found: [{ id: 'am1', userId: USER, isActive: true }],
      });

      const result = await service.listAppMembers(TENANT, APP);

      expect(integrations.assertClientAppInTenant).toHaveBeenCalledWith(TENANT, APP);
      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ clientAppId: APP, isActive: true }),
        }),
      );
      expect(result).toHaveLength(1);
    });
  });

  describe('hasAccess', () => {
    it('is true only for an active grant', async () => {
      const { service } = makeService({
        existing: { id: 'am1', isActive: true },
      });
      await expect(service.hasAccess(USER, APP)).resolves.toBe(true);
    });

    it('is false (default-deny) when no row exists', async () => {
      const { service } = makeService({ existing: null });
      await expect(service.hasAccess(USER, APP)).resolves.toBe(false);
    });
  });
});
