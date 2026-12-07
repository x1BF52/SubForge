import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..', '..');

function parseBool(val: string | undefined, defaultVal = false): boolean {
  if (val === undefined || val === '') return defaultVal;
  return ['1', 'true', 'yes', 'on'].includes(val.toLowerCase());
}

export const config = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '0.0.0.0',
  dataDir: path.resolve(process.env.DATA_DIR || path.join(projectRoot, 'data')),
  webDistDir: path.resolve(process.env.WEB_DIST_DIR || path.join(projectRoot, 'web', 'dist')),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  disableAuth: parseBool(process.env.DISABLE_AUTH, false),
  cookieSecure: parseBool(process.env.COOKIE_SECURE, false),
  trustProxy: parseBool(process.env.TRUST_PROXY, false),
  allowPrivateFetch: parseBool(process.env.ALLOW_PRIVATE_FETCH, false),
  tlsCertFile: (process.env.TLS_CERT_FILE || '').trim(),
  tlsKeyFile: (process.env.TLS_KEY_FILE || '').trim(),
  defaultFetchProxy: process.env.DEFAULT_FETCH_PROXY || '',
  defaultGithubMirror: process.env.DEFAULT_GITHUB_MIRROR || '',
  maxFetchBytes: 25 * 1024 * 1024, // 25MB
  fetchTimeoutMs: 25_000,
};
