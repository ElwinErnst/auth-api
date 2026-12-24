import { NotFoundException } from '@nestjs/common';
import { parseOAuthConfig } from '../../config/oauth.config';
import {
  isAcceptableRedirectUri,
  OAuthClientsService,
} from './oauth-clients.service';
import { OAuthError } from './oauth-error';

describe('isAcceptableRedirectUri', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'http://localhost:6274/oauth/callback',
    'http://127.0.0.1:8080/cb',
  ])('accepts %s', (uri) => {
    expect(isAcceptableRedirectUri(uri, null)).toBe(true);
  });

  it.each([
    'http://claude.ai/api/mcp/auth_callback',
    'https://claude.ai/cb#fragment',
    'javascript:alert(1)',
    'not a url',
    'https://user:pass@claude.ai/cb',
  ])('rejects %s', (uri) => {
    expect(isAcceptableRedirectUri(uri, null)).toBe(false);
  });

  it('enforces the allowlist exactly when configured', () => {
    const allowlist = ['https://claude.ai/api/mcp/auth_callback'];
    expect(
      isAcceptableRedirectUri(
        'https://claude.ai/api/mcp/auth_callback',
        allowlist,
      ),
    ).toBe(true);
    expect(
      isAcceptableRedirectUri('https://claude.ai/api/mcp/other', allowlist),
    ).toBe(false);
  });
});

describe('OAuthClientsService.register', () => {
  let repo: { create: jest.Mock; save: jest.Mock; findOne: jest.Mock };
  let audit: { emit: jest.Mock };
  let service: OAuthClientsService;

  beforeEach(() => {
    repo = {
      create: jest.fn((value: object) => value),
      save: jest.fn((value: object) =>
        Promise.resolve({ ...value, createdAt: new Date(0) }),
      ),
      findOne: jest.fn(),
    };
    audit = { emit: jest.fn().mockResolvedValue(undefined) };
    const config = parseOAuthConfig({
      NODE_ENV: 'production',
      AUTH_PUBLIC_URL: 'https://auth.example.com',
      OAUTH_RESOURCES: '{"https://crm.example.com/mcp":"crm-mcp"}',
    });
    service = new OAuthClientsService(
      repo as never,
      audit as never,
      { get: () => config } as never,
    );
  });

  it('registers a public client and audits it', async () => {
    const response = await service.register({
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });

    expect(response).toEqual({
      client_id: expect.any(String) as unknown,
      client_id_issued_at: 0,
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ audience: 'crm-mcp', tenantId: null }),
    );
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'OAUTH_CLIENT_REGISTERED' }),
    );
  });

  it.each([
    [{ redirect_uris: ['http://evil.example.com/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: [] }, 'invalid_redirect_uri'],
    [{}, 'invalid_redirect_uri'],
    [
      {
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'client_secret_basic',
      },
      'invalid_client_metadata',
    ],
    [
      {
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        grant_types: ['client_credentials'],
      },
      'invalid_client_metadata',
    ],
  ])('rejects %j', async (metadata, code) => {
    const error = await service
      .register(metadata as Record<string, unknown>)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OAuthError);
    expect(error).toMatchObject({ code });
    expect((error as OAuthError).getStatus()).toBe(400);
    expect(repo.save).not.toHaveBeenCalled();
  });
});

describe('OAuthClientsService admin (list/delete)', () => {
  let repo: { find: jest.Mock; findOne: jest.Mock; remove: jest.Mock };
  let audit: { emit: jest.Mock };
  let service: OAuthClientsService;

  beforeEach(() => {
    repo = {
      find: jest.fn(),
      findOne: jest.fn(),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    audit = { emit: jest.fn().mockResolvedValue(undefined) };
    service = new OAuthClientsService(
      repo as never,
      audit as never,
      { get: () => parseOAuthConfig({ NODE_ENV: 'test' }) } as never,
    );
  });

  it('lists all registered clients, oldest first', async () => {
    const clients = [{ clientId: 'c1' }, { clientId: 'c2' }];
    repo.find.mockResolvedValue(clients);

    await expect(service.listClients()).resolves.toBe(clients);
    expect(repo.find).toHaveBeenCalledWith({ order: { createdAt: 'ASC' } });
  });

  it('deletes a client and audits it at the platform level', async () => {
    const client = { clientId: 'c1', clientName: 'validacion-redirect-claude' };
    repo.findOne.mockResolvedValue(client);

    await service.deleteClient('c1', { ip: '1.2.3.4', userAgent: 'ua' });

    expect(repo.remove).toHaveBeenCalledWith(client);
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OAUTH_CLIENT_DELETED',
        resourceType: 'oauth_client',
        resourceId: 'c1',
        outcome: 'success',
      }),
    );
  });

  it('throws NotFound and neither deletes nor audits when the client is missing', async () => {
    repo.findOne.mockResolvedValue(null);

    await expect(service.deleteClient('missing')).rejects.toThrow(
      NotFoundException,
    );
    expect(repo.remove).not.toHaveBeenCalled();
    expect(audit.emit).not.toHaveBeenCalled();
  });
});
