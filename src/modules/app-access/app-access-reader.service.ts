import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AppMembership } from './entities/app-membership.entity';

/**
 * Read-only lookup of a user's app access, used at token-issuance time to stamp
 * the `apps` claim. It depends only on the AppMembership repository (no
 * IntegrationsService/MembershipsService), so AuthModule and PasskeysModule can
 * use it without the circular dependency that importing the full AppAccessModule
 * would create (AppAccessModule -> IntegrationsModule -> AuthModule).
 */
@Injectable()
export class AppAccessReaderService {
  constructor(
    @InjectRepository(AppMembership)
    private readonly appMemberships: Repository<AppMembership>,
  ) {}

  /**
   * Active ClientApp ids the user may access within the tenant, oldest grant
   * first. Default-deny: returns `[]` when the user has no active grant.
   */
  async listUserAppIds(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.appMemberships.find({
      where: { userId, isActive: true, clientApp: { tenantId } },
      relations: { clientApp: true },
      order: { createdAt: 'ASC' },
    });
    return rows.map((row) => row.clientAppId);
  }
}
