import {
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  UseGuards,
} from '@nestjs/common';

import { InternalServiceGuard } from '../../common/guards/internal-service.guard';
import { OAuthClientsService } from './oauth-clients.service';

type OAuthClientSummary = {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  grantTypes: string[];
  tenantId: string | null;
  audience: string | null;
  createdAt: string;
};

/**
 * Platform-level admin surface for the OAuth authorization server. Dynamic
 * client registration (RFC 7591) is open and tenant-less, so cleanup of stale
 * clients is a platform operation, not a per-tenant one: these routes sit behind
 * the internal service guard (service-to-service HMAC), consistent with the
 * other `/internal` endpoints.
 */
@Controller('internal/oauth/clients')
@UseGuards(InternalServiceGuard)
export class OAuthAdminController {
  constructor(private readonly clientsService: OAuthClientsService) {}

  @Get()
  async list(): Promise<OAuthClientSummary[]> {
    const clients = await this.clientsService.listClients();
    return clients.map((client) => ({
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUris: client.redirectUris,
      grantTypes: client.grantTypes,
      tenantId: client.tenantId,
      audience: client.audience,
      createdAt: client.createdAt.toISOString(),
    }));
  }

  @Delete(':clientId')
  @HttpCode(204)
  async remove(
    @Param('clientId') clientId: string,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<void> {
    await this.clientsService.deleteClient(clientId, {
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
  }
}
