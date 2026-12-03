import crypto from 'node:crypto';
import fs from 'node:fs';

export interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

export interface VerifyFirebaseTokenOptions {
  projectId?: string;
  nowSeconds?: number;
  fetchCertificates?: () => Promise<Record<string, string>>;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedProjectId: string | null = null;
let cachedCerts: Record<string, string> = {};
let cachedCertsExpiresAt = 0;

export function getFirebaseProjectId(): string {
  const fromEnv = process.env.FIREBASE_PROJECT_ID?.trim() || process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  if (fromEnv) return fromEnv;
  if (cachedProjectId) return cachedProjectId;

  try {
    const configPath = new URL('../firebase-applet-config.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {projectId?: string};
    if (parsed.projectId && typeof parsed.projectId === 'string') {
      cachedProjectId = parsed.projectId.trim();
      return cachedProjectId;
    }
  } catch {
    // Fallback below if config is bundled without relative fs access
  }

  return 'gen-lang-client-0926501627';
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const raw = Buffer.from(padded, 'base64').toString('utf-8');
  return JSON.parse(raw) as T;
}

function decodeBase64UrlBytes(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
}

function parseCacheMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 60 ? parsed : 3600;
}

async function fetchGooglePublicCertificates(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && Object.keys(cachedCerts).length > 0 && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const res = await fetch(GOOGLE_CERTS_URL, {method: 'GET'});
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public signing certificates (HTTP ${res.status}).`);
  }

  const certs = (await res.json()) as Record<string, string>;
  if (!certs || typeof certs !== 'object' || Object.keys(certs).length === 0) {
    throw new Error('Firebase signing certificate response was empty.');
  }

  const maxAgeSec = parseCacheMaxAgeSeconds(res.headers.get('cache-control'));
  cachedCerts = certs;
  cachedCertsExpiresAt = now + maxAgeSec * 1000;
  return certs;
}

export async function verifyFirebaseIdToken(
  authHeaderOrToken: string | undefined,
  options: VerifyFirebaseTokenOptions = {}
): Promise<VerifiedFirebaseToken> {
  const raw = String(authHeaderOrToken || '').trim();
  const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw;
  if (!token) {
    throw new Error('Missing Firebase authentication token.');
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error('Malformed Firebase authentication token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;

  let header: {alg?: unknown; kid?: unknown; typ?: unknown};
  let payload: {
    aud?: unknown;
    iss?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
  };

  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    throw new Error('Invalid Firebase token encoding.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('Unsupported or unsigned authentication token header.');
  }

  const projectId = options.projectId || getFirebaseProjectId();
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSec = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof payload.aud !== 'string' || payload.aud !== projectId) {
    throw new Error('Authentication token audience mismatch.');
  }
  if (typeof payload.iss !== 'string' || payload.iss !== expectedIssuer) {
    throw new Error('Authentication token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Authentication token subject is invalid.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Authentication token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Authentication token issued-at time is invalid.');
  }
  if (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + 60) {
    throw new Error('Authentication token auth_time is invalid.');
  }

  const getCerts = options.fetchCertificates || (() => fetchGooglePublicCertificates(false));
  let certs = await getCerts();
  let certPem = certs[header.kid];

  if (!certPem && !options.fetchCertificates) {
    certs = await fetchGooglePublicCertificates(true);
    certPem = certs[header.kid];
  }

  if (!certPem || typeof certPem !== 'string') {
    throw new Error('Authentication token signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const sigBytes = decodeBase64UrlBytes(signatureB64);
  let validSig = false;
  try {
    const publicKey = crypto.createPublicKey(certPem);
    validSig = verifier.verify(publicKey, sigBytes);
  } catch {
    validSig = false;
  }

  if (!validSig) {
    throw new Error('Authentication token cryptographic signature check failed.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: payload.email_verified === true,
  };
}
