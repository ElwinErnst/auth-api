import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AccessJwtGuard } from '../../common/guards/access-jwt.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentAuth } from '../../common/decorators/current-auth.decorator';
import { AccessTokenPayload } from '../auth/types/access-token-payload.type';
import { AppAccessService } from './app-access.service';
import { GrantAppAccessDto } from './dto/grant-app-access.dto';

/**
 * Per-user access to a tenant's ClientApps (Capa 1 — directory source of truth).
 * Only tenant OWNER/ADMIN may grant, revoke, or list; TenantScopeGuard pins the
 * :tenantId path to the caller's own tenant.
 */
@Controller()
@UseGuards(AccessJwtGuard, RolesGuard, TenantScopeGuard)
@Roles('OWNER', 'ADMIN')
export class AppAccessController {
  constructor(private readonly appAccessService: AppAccessService) {}

  @Get('tenants/:tenantId/client-apps/:clientAppId/members')
  listAppMembers(
    @Param('tenantId') tenantId: string,
    @Param('clientAppId') clientAppId: string,
  ) {
    return this.appAccessService.listAppMembers(tenantId, clientAppId);
  }

  @Post('tenants/:tenantId/client-apps/:clientAppId/members')
  grant(
    @Param('tenantId') tenantId: string,
    @Param('clientAppId') clientAppId: string,
    @Body() dto: GrantAppAccessDto,
    @CurrentAuth() currentAuth: AccessTokenPayload,
  ) {
    return this.appAccessService.grant(
      tenantId,
      clientAppId,
      dto.userId,
      currentAuth.sub,
    );
  }

  @Delete('tenants/:tenantId/client-apps/:clientAppId/members/:userId')
  @HttpCode(204)
  revoke(
    @Param('tenantId') tenantId: string,
    @Param('clientAppId') clientAppId: string,
    @Param('userId') userId: string,
  ) {
    return this.appAccessService.revoke(tenantId, clientAppId, userId);
  }

  @Get('tenants/:tenantId/users/:userId/app-access')
  listUserApps(
    @Param('tenantId') tenantId: string,
    @Param('userId') userId: string,
  ) {
    return this.appAccessService.listUserApps(tenantId, userId);
  }
}
