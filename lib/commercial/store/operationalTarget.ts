/**
 * Operational commercial persistence uses the Fine Diet database the app
 * already names. It does not open a second host, and it does not treat a
 * loopback address as that database.
 */

export interface FineDietSqlTarget {
  projectRef: string;
  apiHost: string;
  sqlHost: string;
  database: string;
  role: string;
  password: string;
  port: number;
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
 * The SQL target must be the same project the app already uses.
 * A missing URL, a different project, or a database other than `postgres` throws
 * before a socket is opened.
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
  if (!sqlHost.includes(projectRef)) {
    throw new Error(
      'Commercial persistence refuses a database host outside the existing Fine Diet project. Nothing was written.',
    );
  }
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
  const port = sql.port ? Number(sql.port) : 5432;
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('The existing Fine Diet SQL connection has no usable port. Nothing was written.');
  }
  return { projectRef, apiHost, sqlHost, database, role, password, port };
}
