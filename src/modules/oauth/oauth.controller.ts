import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Ip,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { OAuthConfig } from '../../config/oauth.config';
import {
  buildAuthorizePageCsp,
  renderAuthorizeError,
  renderAuthorizeForm,
} from './authorize-page';
import { OAuthClientsService } from './oauth-clients.service';
import { constantTimeEqual, generateOpaqueToken } from './oauth-crypto.util';
import { OAuthError } from './oauth-error';
import { OAUTH_CSRF_COOKIE } from './oauth.constants';
import {
  AuthorizationRequestError,
  OAuthService,
  type ValidatedAuthorizationRequest,
} from './oauth.service';

type Params = Record<string, unknown>;

const CSRF_TTL_SECONDS = 600;
const MAX_EMAIL_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 512;
const MAX_TENANT_LENGTH = 100;

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }
  return cookies;
}

function stringField(body: Params, name: string, max: number): string | null {
  const value = body[name];
  if (typeof value !== 'string') return null;
  const trimmed = name === 'password' ? value : value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

@Controller('oauth')
export class OAuthController {
  private readonly config: OAuthConfig;

  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientsService: OAuthClientsService,
    configService: ConfigService,
  ) {
    this.config = configService.get<OAuthConfig>('oauth')!;
  }

  // Open registration endpoint: keep it far below the global limit.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @HttpCode(201)
  register(
    @Body() body: Params,
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') userAgent?: string,
    @Ip() ip?: string,
  ) {
    this.assertEnabled();
    res.setHeader('Cache-Control', 'no-store');
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new OAuthError(
        'invalid_client_metadata',
        'Body must be a JSON object',
      );
    }
    return this.clientsService.register(body, { ip, userAgent });
  }

  @Get('authorize')
  async authorizeForm(@Query() query: Params, @Res() res: Response) {
    this.assertEnabled();
    let request: ValidatedAuthorizationRequest;
    try {
      request = await this.oauthService.validateAuthorizationRequest(query);
    } catch (error) {
      return this.handleAuthorizeError(error, res, 302);
    }
    this.renderForm(res, request, {});
  }

  // Same credential brute-force guard as POST /auth/login.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('authorize')
  async authorizeSubmit(
    @Body() body: Params,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('user-agent') userAgent?: string,
    @Ip() ip?: string,
  ) {
    this.assertEnabled();
    const form: Params = body && typeof body === 'object' ? body : {};

    let request: ValidatedAuthorizationRequest;
    try {
      request = await this.oauthService.validateAuthorizationRequest(form);
    } catch (error) {
      return this.handleAuthorizeError(error, res, 303);
    }

    const email = stringField(form, 'email', MAX_EMAIL_LENGTH);
    const tenant = stringField(form, 'tenant', MAX_TENANT_LENGTH);
    const prefill = { email: email ?? undefined, tenant: tenant ?? undefined };

    const cookieToken = parseCookies(req.headers.cookie).get(OAUTH_CSRF_COOKIE);
    const formToken = form.csrf_token;
    if (
      !cookieToken ||
      typeof formToken !== 'string' ||
      !constantTimeEqual(cookieToken, formToken)
    ) {
      return this.renderForm(res, request, {
        ...prefill,
        error: 'El formulario expiró. Volvé a ingresar tus datos.',
      });
    }

    const password = stringField(form, 'password', MAX_PASSWORD_LENGTH);
    const askTenant = !request.client.tenantId;
    if (!email || !password || (askTenant && !tenant)) {
      return this.renderForm(res, request, {
        ...prefill,
        error: 'Completá todos los campos.',
      });
    }

    let redirectUrl: string;
    try {
      redirectUrl = await this.oauthService.authorize(
        request,
        { email, password, ...(tenant ? { tenantSlug: tenant } : {}) },
        { ip: ip ?? null, userAgent: userAgent ?? null },
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        // Generic on purpose: never reveal which of user/password/tenant failed.
        return this.renderForm(res, request, {
          ...prefill,
          error: 'No pudimos iniciar sesión con esos datos.',
        });
      }
      throw error;
    }

    this.clearCsrfCookie(res);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(303, redirectUrl);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('token')
  @HttpCode(200)
  token(@Body() body: Params, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    this.assertEnabled();
    return this.oauthService.token(
      body && typeof body === 'object' ? body : {},
    );
  }

  private assertEnabled(): void {
    if (!this.config.publicUrl) {
      throw new NotFoundException();
    }
  }

  private handleAuthorizeError(
    error: unknown,
    res: Response,
    redirectStatus: 302 | 303,
  ): void {
    if (!(error instanceof AuthorizationRequestError)) throw error;

    res.setHeader('Cache-Control', 'no-store');
    if (error.redirectable && error.redirectUri) {
      res.redirect(
        redirectStatus,
        this.oauthService.buildRedirect(error.redirectUri, {
          error: error.code,
          error_description: error.description,
          ...(error.state ? { state: error.state } : {}),
        }),
      );
      return;
    }

    res
      .status(400)
      .setHeader('Content-Security-Policy', buildAuthorizePageCsp())
      .type('html')
      .send(renderAuthorizeError(error.description));
  }

  private renderForm(
    res: Response,
    request: ValidatedAuthorizationRequest,
    options: { error?: string; email?: string; tenant?: string },
  ): void {
    const csrfToken = generateOpaqueToken();
    const secure = this.config.publicUrl!.startsWith('https:');
    res.cookie(OAUTH_CSRF_COOKIE, csrfToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/api/oauth',
      maxAge: CSRF_TTL_SECONDS * 1000,
    });

    const html = renderAuthorizeForm({
      clientName: request.client.clientName ?? 'Una aplicación',
      hiddenFields: {
        response_type: 'code',
        client_id: request.client.clientId,
        redirect_uri: request.redirectUri,
        state: request.state,
        code_challenge: request.codeChallenge,
        code_challenge_method: 'S256',
        ...(request.scope ? { scope: request.scope } : {}),
        ...(request.resource ? { resource: request.resource } : {}),
      },
      csrfToken,
      askTenant: !request.client.tenantId,
      ...options,
    });

    res
      .status(200)
      .setHeader('Cache-Control', 'no-store')
      .setHeader(
        'Content-Security-Policy',
        buildAuthorizePageCsp(request.redirectUri),
      )
      .type('html')
      .send(html);
  }

  private clearCsrfCookie(res: Response): void {
    res.clearCookie(OAUTH_CSRF_COOKIE, { path: '/api/oauth' });
  }
}
