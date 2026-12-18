import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AppMembership } from './entities/app-membership.entity';
import { IntegrationsService } from '../integrations/integrations.service';
import { MembershipsService } from '../memberships/memberships.service';

/**
 * Directory source of truth for per-user access to a ClientApp (access only,
 * default-deny). No role is stored here: whether a person may *enter* an app is
 * all this answers; what they may *do* once inside is each app's own concern.
 */
@Injectable()
export class AppAccessService {
  constructor(
    @InjectRepository(AppMembership)
    private readonly appMembershipsRepository: Repository<AppMembership>,
    private readonly integrationsService: IntegrationsService,
    private readonly membershipsService: MembershipsService,
  ) {}

  async grant(
    tenantId: string,
    clientAppId: string,
    userId: string,
    grantedByUserId: string,
  ): Promise<AppMembership> {
    // BOLA-safe: 404s if the app is not in the caller's tenant.
    await this.integrationsService.assertClientAppInTenant(tenantId, clientAppId);

    // Tenant isolation: you can only grant app access to an active member of
    // the same tenant, never to an outsider.
    const membership = await this.membershipsService.findActiveMembership(
      userId,
      tenantId,
    );
    if (!membership) {
      throw new BadRequestException(
        'User is not an active member of this tenant',
      );
    }

    const existing = await this.appMembershipsRepository.findOne({
      where: { clientAppId, userId },
    });

    if (existing) {
      if (existing.isActive) {
        throw new ConflictException('App access already granted');
      }
      // Reactivate a previously revoked grant instead of duplicating the row.
      existing.isActive = true;
      existing.grantedByUserId = grantedByUserId;
      return this.appMembershipsRepository.save(existing);
    }

    return this.appMembershipsRepository.save(
      this.appMembershipsRepository.create({
        clientAppId,
        userId,
        isActive: true,
        grantedByUserId,
      }),
    );
  }

  async revoke(
    tenantId: string,
    clientAppId: string,
    userId: string,
  ): Promise<void> {
    await this.integrationsService.assertClientAppInTenant(tenantId, clientAppId);

    const existing = await this.appMembershipsRepository.findOne({
      where: { clientAppId, userId, isActive: true },
    });
    if (!existing) {
      throw new NotFoundException('App access not found');
    }

    // Soft-revoke: keep the row so the grant/revoke history stays auditable.
    existing.isActive = false;
    await this.appMembershipsRepository.save(existing);
  }

  async listAppMembers(
    tenantId: string,
    clientAppId: string,
  ): Promise<AppMembership[]> {
    await this.integrationsService.assertClientAppInTenant(tenantId, clientAppId);

    return this.appMembershipsRepository.find({
      where: { clientAppId, isActive: true },
      relations: { user: true },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * The apps a user may access within a tenant. This is the exact query the
   * future claims layer (Capa 2) will read to stamp the token.
   */
  async listUserApps(
    tenantId: string,
    userId: string,
  ): Promise<AppMembership[]> {
    return this.appMembershipsRepository.find({
      where: { userId, isActive: true, clientApp: { tenantId } },
      relations: { clientApp: true },
      order: { createdAt: 'ASC' },
    });
  }

  async hasAccess(userId: string, clientAppId: string): Promise<boolean> {
    const row = await this.appMembershipsRepository.findOne({
      where: { userId, clientAppId, isActive: true },
    });
    return row !== null;
  }
}
