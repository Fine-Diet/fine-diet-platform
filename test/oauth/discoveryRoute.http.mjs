/**
 * Discovery chain through a production Next.js server.
 * Run after `npm run build`. The server is this script's child process.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { exportJWK, generateKeyPair } from 'jose';

const port = 3947;
const origin = `http://127.0.0.1:${port}`;
const issuer = 'https://myfinediet.com/api/member/oauth';
const resource = 'https://myfinediet.com/api/mcp';

const { privateKey } = await generateKeyPair('RS256', { extractable: true });
const jwk = await exportJWK(privateKey);
jwk.kid = 'discovery-route-test';
jwk.alg = 'RS256';
jwk.use = 'sig';

const env = {
  ...process.env,
  PORT: String(port),
  NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'discovery-route-test-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'discovery-route-test-service',
  NEXT_PUBLIC_SITE_URL: 'https://myfinediet.com',
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I',
  MEMBER_OAUTH_ENABLED: 'true',
  MEMBER_MCP_PRODUCTION_TRANSPORT: 'true',
  MEMBER_OAUTH_ISSUER: issuer,
  MEMBER_MCP_RESOURCE: resource,
  MEMBER_OAUTH_COOKIE_KEYS: 'discovery-route-test-cookie',
  MEMBER_OAUTH_JWKS: JSON.stringify({ keys: [jwk] }),
  MEMBER_OAUTH_CLIENTS: JSON.stringify([{
    client_id: 'chatgpt-production',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'native',
  }]),
  MEMBER_CANARY_AUTH_USER_ID: '11111111-1111-4111-8111-111111111111',
};

const child = spawn('npx', ['next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk; });
child.stderr.on('data', (chunk) => { logs += chunk; });

async function ready() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/member/oauth/authorization-server-metadata`);
      if (response.status === 200) return;
    } catch {
      // server still binding
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Next server did not serve metadata.\n${logs.slice(-2000)}`);
}

async function get(path) {
  const response = await fetch(`${origin}${path}`, { headers: { accept: 'application/json' } });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 180); }
  return { status: response.status, body, www: response.headers.get('www-authenticate') || '' };
}

try {
  await ready();
  const mcp = await get('/api/mcp');
  const resourceDoc = await get('/.well-known/oauth-protected-resource/api/mcp');
  const canonical = await get('/.well-known/oauth-authorization-server/api/member/oauth');
  const direct = await get('/api/member/oauth/.well-known/oauth-authorization-server');
  const failures = [];
  if (mcp.status !== 401) failures.push(`mcp ${mcp.status}`);
  if (!mcp.www.includes('resource_metadata="https://myfinediet.com/.well-known/oauth-protected-resource/api/mcp"')) {
    failures.push('mcp challenge missing resource metadata');
  }
  if (resourceDoc.status !== 200) failures.push(`resource ${resourceDoc.status}`);
  if (resourceDoc.body?.resource !== resource) failures.push('resource url');
  if (resourceDoc.body?.authorization_servers?.[0] !== issuer) failures.push('authorization server');
  const scopes = resourceDoc.body?.scopes_supported;
  if (JSON.stringify(scopes) !== JSON.stringify(['food.read', 'journal.read', 'journal.write'])) {
    failures.push('scopes');
  }
  if (canonical.status !== 200 || typeof canonical.body !== 'object') failures.push(`canonical ${canonical.status}`);
  if (canonical.body?.issuer !== issuer) failures.push(`issuer ${canonical.body?.issuer}`);
  const mounted = `${origin}/api/member/oauth/`;
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint']) {
    const value = canonical.body?.[field];
    if (typeof value !== 'string' || !value.startsWith(mounted)) failures.push(`${field} ${value}`);
  }
  if (!canonical.body?.code_challenge_methods_supported?.includes('S256')) failures.push('pkce');
  if (canonical.body?.registration_endpoint) failures.push('registration advertised');
  if (direct.status !== 200 || direct.body?.issuer !== issuer) failures.push(`direct ${direct.status}`);
  if (failures.length) {
    console.error(JSON.stringify({ failures, canonical: canonical.body?.issuer ?? canonical.body }, null, 2));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({
      mcp: mcp.status,
      resource: resourceDoc.status,
      canonical: canonical.status,
      issuer: canonical.body.issuer,
      authorization_endpoint: canonical.body.authorization_endpoint,
      token_endpoint: canonical.body.token_endpoint,
      jwks_uri: canonical.body.jwks_uri,
      revocation_endpoint: canonical.body.revocation_endpoint,
      pkce: canonical.body.code_challenge_methods_supported,
      registration: Boolean(canonical.body.registration_endpoint),
      direct: direct.status,
    }));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'discovery route failed');
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await once(child, 'exit').catch(() => undefined);
}
