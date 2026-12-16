import { createHash } from 'crypto';

// Kept in a single <style> block whose hash goes into the page CSP, so the
// page needs neither inline scripts nor 'unsafe-inline'.
const STYLE = `
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f7;color:#1f2328;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border:1px solid #d0d7de;border-radius:12px;padding:32px;width:100%;max-width:380px;box-sizing:border-box}
h1{font-size:20px;margin:0 0 8px}
p{margin:0 0 20px;font-size:14px;color:#57606a}
label{display:block;font-size:14px;font-weight:600;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #d0d7de;border-radius:6px;font-size:15px}
button{margin-top:20px;width:100%;padding:11px;border:0;border-radius:6px;background:#1f6feb;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
.error{background:#ffebe9;border:1px solid #ff8182;color:#82071e;padding:10px;border-radius:6px;font-size:14px;margin-bottom:12px}
`;

export const AUTHORIZE_PAGE_STYLE_HASH = `sha256-${createHash('sha256')
  .update(STYLE, 'utf8')
  .digest('base64')}`;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * CSP for the authorization pages. `form-action` must also allow the
 * client's redirect origin: browsers enforce it on the redirect that follows
 * the form submission.
 */
export function buildAuthorizePageCsp(redirectUri?: string): string {
  const formAction = ["'self'"];
  if (redirectUri) formAction.push(new URL(redirectUri).origin);
  return [
    "default-src 'none'",
    `style-src '${AUTHORIZE_PAGE_STYLE_HASH}'`,
    `form-action ${formAction.join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}

function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export type AuthorizeFormInput = {
  clientName: string;
  /** Authorization request parameters echoed back on submit. */
  hiddenFields: Record<string, string>;
  csrfToken: string;
  askTenant: boolean;
  email?: string;
  tenant?: string;
  error?: string;
};

export function renderAuthorizeForm(input: AuthorizeFormInput): string {
  const hidden = Object.entries({
    ...input.hiddenFields,
    csrf_token: input.csrfToken,
  })
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join('\n');

  const tenantField = input.askTenant
    ? `<label for="tenant">Organización</label>
<input id="tenant" name="tenant" type="text" required autocomplete="organization" value="${escapeHtml(input.tenant ?? '')}">`
    : '';

  const error = input.error
    ? `<div class="error" role="alert">${escapeHtml(input.error)}</div>`
    : '';

  return layout(
    'Iniciar sesión',
    `<h1>Iniciar sesión</h1>
<p><strong>${escapeHtml(input.clientName)}</strong> solicita acceso a tu cuenta. Ingresá tus credenciales para autorizarlo.</p>
${error}
<form method="post" action="authorize">
${hidden}
<label for="email">Email</label>
<input id="email" name="email" type="email" required autocomplete="username" value="${escapeHtml(input.email ?? '')}">
<label for="password">Contraseña</label>
<input id="password" name="password" type="password" required autocomplete="current-password">
${tenantField}
<button type="submit">Autorizar</button>
</form>`,
  );
}

export function renderAuthorizeError(description: string): string {
  return layout(
    'Solicitud inválida',
    `<h1>Solicitud de autorización inválida</h1>
<p>${escapeHtml(description)}</p>`,
  );
}
