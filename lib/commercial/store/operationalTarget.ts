/**
 * Operational commercial persistence uses the Fine Diet database the app
 * already names. The direct SQL host is `db.<projectRef>.supabase.co`.
 * The shared Supavisor pooler does not put the project ref in the hostname,
 * so the only accepted pooler is the host the management API returned for
 * these projects, and the role must be `commercial_runtime.<projectRef>`.
 */

export const FINE_DIET_SUPAVISOR_HOST = 'aws-1-us-east-2.pooler.supabase.com';
export const FINE_DIET_SUPAVISOR_PORT = 6543;
export const FINE_DIET_DIRECT_PORT = 5432;
export const COMMERCIAL_RUNTIME_ROLE = 'commercial_runtime';

export interface FineDietSqlTarget {
  projectRef: string;
  apiHost: string;
  sqlHost: string;
  database: string;
  role: string;
  password: string;
  port: number;
  transport: 'direct' | 'supavisor';
}

export function isOperationalCommercialEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.COMMERCIAL_PERSISTENCE?.trim() === 'fine_diet') return true;
  if (env.NODE_ENV === 'production') return true;
  const vercel = env.VERCEL_ENV?.trim();
  return vercel === 'production' || vercel === 'preview';
}

export function fineDietProjectRef(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || env.SUPABASE_URL?.trim() || '';
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (!host.endsWith('.supabase.co')) return null;
    const ref = host.slice(0, -'.supabase.co'.length);
    if (!ref || ref.includes('.') || ref === 'db') return null;
    return ref;
  } catch {
    return null;
  }
}

/**
 * The SQL target must be the same project the app already uses, through either
 * the direct host or the verified Supavisor host. A mismatched project, an
 * unauthorized role, or any other endpoint throws before a socket is opened.
 */
export function assertOperationalFineDietTarget(env: NodeJS.ProcessEnv = process.env): FineDietSqlTarget {
  const rawApi = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || env.SUPABASE_URL?.trim() || '';
  const projectRef = fineDietProjectRef(env);
  if (!rawApi || !projectRef) {
    throw new Error(
      'The existing Fine Diet project is not configured. No commercial fixture was written.',
    );
  }
  const apiHost = new URL(rawApi).hostname.toLowerCase();
  const sqlUrl = env.SUPABASE_DB_URL?.trim() ?? '';
  if (!sqlUrl) {
    throw new Error(
      'The existing Fine Diet database has no SQL connection in this process. No fixture was written.',
    );
  }
  let sql: URL;
  try {
    sql = new URL(sqlUrl);
  } catch {
    throw new Error('The existing Fine Diet SQL connection is not a URL. Nothing was written.');
  }
  const sqlHost = sql.hostname.toLowerCase();
  const database = decodeURIComponent(sql.pathname.replace(/^\//, ''));
  if (database !== 'postgres') {
    throw new Error(
      'Commercial persistence only uses the existing Fine Diet database named postgres. Nothing was written.',
    );
  }
  const role = decodeURIComponent(sql.username);
  if (!role) {
    throw new Error('Commercial persistence requires the database role on the existing Fine Diet connection.');
  }
  const password = decodeURIComponent(sql.password);
  if (!password) {
    throw new Error('Commercial persistence requires the existing Fine Diet database credential. Nothing was written.');
  }
  rejectUntrustedTls(sql);
  const directHost = `db.${projectRef}.supabase.co`;
  const poolerRole = `${COMMERCIAL_RUNTIME_ROLE}.${projectRef}`;
  if (sqlHost === directHost) {
    const port = sql.port ? Number(sql.port) : FINE_DIET_DIRECT_PORT;
    assertPort(port);
    if (port !== FINE_DIET_DIRECT_PORT) refuseUntrusted();
    if (role !== COMMERCIAL_RUNTIME_ROLE) refuseRole(role, projectRef);
    return { projectRef, apiHost, sqlHost, database, role, password, port, transport: 'direct' };
  }
  if (sqlHost === FINE_DIET_SUPAVISOR_HOST) {
    const port = sql.port ? Number(sql.port) : Number.NaN;
    assertPort(port);
    if (port !== FINE_DIET_SUPAVISOR_PORT) refuseUntrusted();
    if (role !== poolerRole) refuseRole(role, projectRef);
    return { projectRef, apiHost, sqlHost, database, role, password, port, transport: 'supavisor' };
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/.test(sqlHost)) {
    throw new Error(
      'Commercial persistence refuses a database host outside the existing Fine Diet project. Nothing was written.',
    );
  }
  refuseUntrusted();
}

function assertPort(port: number): void {
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('The existing Fine Diet SQL connection has no usable port. Nothing was written.');
  }
}

function rejectUntrustedTls(sql: URL): void {
  const sslMode = sql.searchParams.get('sslmode')?.toLowerCase() ?? '';
  const sslFlag = sql.searchParams.get('ssl')?.toLowerCase() ?? '';
  if (
    sslMode === 'disable' ||
    sslMode === 'allow' ||
    sslMode === 'prefer' ||
    sslMode === 'no-verify' ||
    sslFlag === 'false' ||
    sslFlag === '0'
  ) {
    refuseUntrusted();
  }
}

function refuseRole(role: string, projectRef: string): never {
  const suffix = role.startsWith(`${COMMERCIAL_RUNTIME_ROLE}.`)
    ? role.slice(COMMERCIAL_RUNTIME_ROLE.length + 1)
    : '';
  if (suffix && suffix !== projectRef) {
    throw new Error(
      'Commercial persistence refuses a database host outside the existing Fine Diet project. Nothing was written.',
    );
  }
  throw new Error('Commercial persistence refuses an unauthorized database role. Nothing was written.');
}

function refuseUntrusted(): never {
  throw new Error('Commercial persistence refuses an untrusted SQL endpoint. Nothing was written.');
}
