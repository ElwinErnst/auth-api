import {
  AUTHORIZE_PAGE_STYLE_HASH,
  buildAuthorizePageCsp,
  renderAuthorizeForm,
} from './authorize-page';

describe('authorize page', () => {
  it('escapes every interpolated value and has no scripts', () => {
    const html = renderAuthorizeForm({
      clientName: '<script>alert(1)</script>',
      hiddenFields: { state: '"><img src=x>' },
      csrfToken: 'tok',
      askTenant: true,
      email: 'a@b.com"',
      error: '<b>x</b>',
    });

    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('value="&quot;&gt;&lt;img src=x&gt;"');
    expect(html).toContain('name="csrf_token" value="tok"');
    expect(html).toContain('name="tenant"');
  });

  it('omits the tenant field for clients with a fixed tenant', () => {
    const html = renderAuthorizeForm({
      clientName: 'Claude',
      hiddenFields: {},
      csrfToken: 'tok',
      askTenant: false,
    });
    expect(html).not.toContain('name="tenant"');
  });

  it('allows the style by hash and the redirect origin as form-action', () => {
    const csp = buildAuthorizePageCsp(
      'https://claude.ai/api/mcp/auth_callback',
    );
    expect(csp).toContain(`style-src '${AUTHORIZE_PAGE_STYLE_HASH}'`);
    expect(csp).toContain("form-action 'self' https://claude.ai");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('script-src');
  });
});
