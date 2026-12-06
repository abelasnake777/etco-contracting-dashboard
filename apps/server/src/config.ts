import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z
    .string({
      required_error: 'DATABASE_URL is not set. Copy .env.example to .env and fill it in.',
    })
    .min(1, 'DATABASE_URL is empty. Copy .env.example to .env and fill it in.')
    .refine((v) => /^postgres(ql)?:\/\//.test(v), 'DATABASE_URL must start with postgresql://'),
  /** Optional path to a CA certificate (e.g. Supabase's root CA) to fully verify the server certificate. */
  DATABASE_CA_CERT: z.string().optional(),
  INSTALLER_KEY: z.string().optional(),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(8737),
  /** Address to bind inside the process. Docker publishes it to 127.0.0.1 only. */
  HOST: z.string().default('127.0.0.1'),
  BACKUP_DIR: z.string().default('./backups'),
  WEB_DIST: z.string().optional(),
  /** GitHub repository checked for new releases (Decision 40); "off" disables. */
  UPDATE_CHECK_REPO: z.string().default('abelasnake777/etco-contracting-dashboard'),
  NODE_ENV: z.string().default('development'),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  db: { connectionString: string; ssl: SslMode };
};

export type SslMode = 'disable' | 'require' | 'verify-full';

/**
 * Splits `sslmode` out of the URL so TLS is configured explicitly (pg's own
 * parsing of sslmode differs between versions).
 *  - disable / absent   → plain TCP (local dev database only)
 *  - require / prefer   → encrypted; certificate verified only if DATABASE_CA_CERT is given
 *  - verify-ca / verify-full → encrypted and verified (needs DATABASE_CA_CERT for Supabase)
 */
export function parseDatabaseUrl(
  raw: string,
  hasCa: boolean,
): { connectionString: string; ssl: SslMode } {
  const url = new URL(raw);
  const mode = (url.searchParams.get('sslmode') ?? 'disable').toLowerCase();
  url.searchParams.delete('sslmode');
  let ssl: SslMode;
  if (mode === 'disable' || mode === 'allow') ssl = 'disable';
  else if (mode === 'verify-ca' || mode === 'verify-full') ssl = 'verify-full';
  else ssl = hasCa ? 'verify-full' : 'require';
  return { connectionString: url.toString(), ssl };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const cfg = parsed.data;
  return { ...cfg, db: parseDatabaseUrl(cfg.DATABASE_URL, Boolean(cfg.DATABASE_CA_CERT)) };
}

/** Removes credentials from any text before it is logged or shown in the UI. */
export function redact(text: string): string {
  return text.replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, '$1***@');
}

/**
 * Builds DATABASE_URL from a string pasted from Supabase (with its [YOUR-PASSWORD]
 * placeholder) plus the password: URL-encodes the password and turns TLS on for Supabase.
 */
/** Matches Supabase's password placeholders: [YOUR-PASSWORD], [YOUR-DATABASE-PASSWORD], [YOUR_PASSWORD]… */
export const PASSWORD_PLACEHOLDER = /\[YOUR[-_ ]?(?:DB[-_ ]?|DATABASE[-_ ]?)?PASSWORD\]/i;

export function buildDatabaseUrl(pasted: string, password: string): string {
  const cleaned = pasted.trim().replace(/^["']|["']$/g, '');
  if (!/^postgres(ql)?:\/\//.test(cleaned)) {
    throw new Error(
      'That does not look like a connection string. It must start with postgresql://',
    );
  }
  // Supabase shows the password as a placeholder, e.g. [YOUR-PASSWORD] or [YOUR-DATABASE-PASSWORD].
  const placeholder = PASSWORD_PLACEHOLDER;
  const withPw = placeholder.test(cleaned) ? cleaned.replace(placeholder, '__PW__') : cleaned; // password already inside (or none needed)
  const url = new URL(withPw.replace('__PW__', 'placeholder'));
  if (placeholder.test(cleaned)) url.password = encodeURIComponent(password);
  const isSupabase = /supabase\.(com|co)$/.test(url.hostname);
  if (isSupabase && !url.searchParams.has('sslmode')) url.searchParams.set('sslmode', 'require');
  return url.toString();
}
