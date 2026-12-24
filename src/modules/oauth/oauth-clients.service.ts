import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import type { OAuthConfig } from '../../config/oauth.config';
import { AuditService } from '../audit/audit.service';
import { OAuthClient } from './entities/oauth-client.entity';
import { OAuthError } from './oauth-error';
import {
  OAUTH_SUPPORTED_GRANT_TYPES,
  PLATFORM_AUDIT_TENANT_ID,
} from './oauth.constants';

const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2000;
const MAX_CLIENT_NAME_LENGTH = 200;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export type ClientRegistrationResponse = {
  client_id: string;
  client_id_issued_at: number;
  client_name?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
};

/**
 * Checks one redirect URI against the registration rules: absolute, no
 * fragment, https (or http on a loopback host for local development) and,
 * when OAUTH_ALLOWED_REDIRECT_URIS is set, an exact member of that list.
 */
export function isAcceptableRedirectUri(
  value: unknown,
  allowlist: string[] | null,
): value is string {
  if (typeof value !== 'string' || value.length > MAX_REDIRECT_URI_LENGTH) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  const schemeOk =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!schemeOk) return false;
  return allowlist === null || allowlist.includes(value);
}

@Injectable()
export class OAuthClientsService {
  private readonly config: OAuthConfig;

  constructor(
    @InjectRepository(OAuthClient)
    private readonly clients: Repository<OAuthClient>,
    private readonly auditService: AuditService,
    configService: ConfigService,
  ) {
    this.config = configService.get<OAuthConfig>('oauth')!;
  }

  findByClientId(clientId: string): Promise<OAuthClient | null> {
    return this.clients.findOne({ where: { clientId } });
  }

  /**
   * Every dynamically-registered OAuth client, oldest first. Dynamic
   * registration (RFC 7591) is open and tenant-less, so this is a platform-level
   * listing used by the internal admin cleanup endpoint.
   */
  listClients(): Promise<OAuthClient[]> {
    return this.clients.find({ order: { createdAt: 'ASC' } });
  }

  /**
   * Removes a registered OAuth client and records a platform audit event.
   * Throws NotFound (without auditing) when the client does not exist.
   */
  async deleteClient(
    clientId: string,
    ctx: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<void> {
    const client = await this.clients.findOne({ where: { clientId } });
    if (!client) {
      throw new NotFoundException('OAuth client not found');
    }

    await this.clients.remove(client);

    await this.auditService.emit({
      tenantId: PLATFORM_AUDIT_TENANT_ID,
      system: 'auth',
      category: 'config',
      action: 'OAUTH_CLIENT_DELETED',
      actorType: 'system',
      resourceType: 'oauth_client',
      resourceId: clientId,
      outcome: 'success',
      detail: {
        clientName: client.clientName,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
    });
  }

  /** RFC 7591 dynamic registration, public clients only. */
  async register(
    metadata: Record<string, unknown>,
    ctx: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<ClientRegistrationResponse> {
    const redirectUris = this.parseRedirectUris(metadata.redirect_uris);

    const authMethod = metadata.token_endpoint_auth_method ?? 'none';
    if (authMethod !== 'none') {
      throw new OAuthError(
        'invalid_client_metadata',
        'Only public clients (token_endpoint_auth_method "none") are supported',
      );
    }

    const grantTypes = this.parseGrantTypes(metadata.grant_types);

    if (
      metadata.response_types !== undefined &&
      !(
        Array.isArray(metadata.response_types) &&
        metadata.response_types.length === 1 &&
        metadata.response_types[0] === 'code'
      )
    ) {
      throw new OAuthError(
        'invalid_client_metadata',
        'response_types must be ["code"]',
      );
    }

    const clientName = this.parseClientName(metadata.client_name);

    const client = await this.clients.save(
      this.clients.create({
        clientId: randomUUID(),
        clientName,
        redirectUris,
        grantTypes,
        tokenEndpointAuthMethod: 'none',
        tenantId: null,
        audience: this.config.defaultAudience,
      }),
    );

    await this.auditService.emit({
      tenantId: PLATFORM_AUDIT_TENANT_ID,
      system: 'auth',
      category: 'config',
      action: 'OAUTH_CLIENT_REGISTERED',
      actorType: 'system',
      resourceType: 'oauth_client',
      resourceId: client.clientId,
      outcome: 'success',
      detail: {
        clientName,
        redirectUris,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
    });

    return {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      ...(clientName == null ? {} : { client_name: clientName }),
      redirect_uris: client.redirectUris,
      grant_types: client.grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  private parseRedirectUris(value: unknown): string[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > MAX_REDIRECT_URIS
    ) {
      throw new OAuthError(
        'invalid_redirect_uri',
        `redirect_uris must be a non-empty array (max ${MAX_REDIRECT_URIS})`,
      );
    }
    for (const uri of value) {
      if (!isAcceptableRedirectUri(uri, this.config.allowedRedirectUris)) {
        throw new OAuthError(
          'invalid_redirect_uri',
          'Each redirect URI must be an allowed https URI (http only for localhost)',
        );
      }
    }
    return [...new Set(value as string[])];
  }

  private parseGrantTypes(value: unknown): string[] {
    if (value === undefined) return [...OAUTH_SUPPORTED_GRANT_TYPES];
    const supported: readonly string[] = OAUTH_SUPPORTED_GRANT_TYPES;
    if (
      !Array.isArray(value) ||
      !value.includes('authorization_code') ||
      value.some((g) => typeof g !== 'string' || !supported.includes(g))
    ) {
      throw new OAuthError(
        'invalid_client_metadata',
        'grant_types must include authorization_code and may only add refresh_token',
      );
    }
    return [...new Set(value as string[])];
  }

  private parseClientName(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
      throw new OAuthError(
        'invalid_client_metadata',
        'client_name must be a string',
      );
    }
    // Strip control characters; the name is shown on the consent page.
    // eslint-disable-next-line no-control-regex
    const name = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (name.length > MAX_CLIENT_NAME_LENGTH) {
      throw new OAuthError(
        'invalid_client_metadata',
        `client_name must be at most ${MAX_CLIENT_NAME_LENGTH} characters`,
      );
    }
    return name || null;
  }
}
