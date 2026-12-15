import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_SESSIONS = 1000;
const SESSION_STORE_DIR = path.resolve('.data');
const SESSION_STORE_PATH = path.join(SESSION_STORE_DIR, 'meta-sessions.enc');

export type OAuthProviderMode = 'unified' | 'instagram' | 'facebook';

export interface ConnectedInstagramAccount {
  provider: OAuthProviderMode;
  igAccountId: string;
  username: string;
  name: string;
  accountType: string;
  profilePictureUrl: string;
  followersCount: number;
  mediaCount: number;
  pageId: string;
  pageName: string;
  pageAccessToken: string;
}

export interface MetaSessionEntry {
  userAccessToken: string;
  accounts: ConnectedInstagramAccount[];
  activeAccountId: string;
  expiresAt: number;
}

interface PendingStateEntry {
  nonceHash: string;
  provider: OAuthProviderMode;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __sheruOAuthPendingStates?: Map<string, PendingStateEntry>;
  __sheruOAuthSessions?: Map<string, MetaSessionEntry>;
  __sheruOAuthSessionsLoaded?: boolean;
};

const pendingStates = (globalStore.__sheruOAuthPendingStates ??= new Map());
const sessions = (globalStore.__sheruOAuthSessions ??= new Map());

function deriveSessionEncryptionKey(): Buffer | null {
  const rawSecret = (process.env['META_APP_SECRET'] || '').trim().replace(/^['"]|['"]$/g, '');
  if (!rawSecret) return null;
  return crypto.createHash('sha256').update(`${rawSecret}::sheru-meta-session-v1`, 'utf8').digest();
}

function persistSessionsToDisk(): void {
  const key = deriveSessionEncryptionKey();
  if (!key) return;
  try {
    const now = Date.now();
    const serializable: Record<string, MetaSessionEntry> = {};
    for (const [sid, entry] of sessions.entries()) {
      if (entry.expiresAt > now) {
        serializable[sid] = entry;
      }
    }
    const plaintext = Buffer.from(JSON.stringify(serializable), 'utf8');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const payload = JSON.stringify({
      v: 1,
      iv: iv.toString('base64'),
      tag: authTag.toString('base64'),
      data: encrypted.toString('base64'),
    });
    fs.mkdirSync(SESSION_STORE_DIR, { recursive: true, mode: 0o700 });
    const tmpPath = `${SESSION_STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, SESSION_STORE_PATH);
  } catch (err) {
    console.warn('Unable to persist encrypted Meta session store:', err instanceof Error ? err.message : err);
  }
}

export function ensureMetaSessionsLoaded(): void {
  if (globalStore.__sheruOAuthSessionsLoaded) return;
  globalStore.__sheruOAuthSessionsLoaded = true;

  const key = deriveSessionEncryptionKey();
  if (!key) return;
  try {
    if (!fs.existsSync(SESSION_STORE_PATH)) return;
    const raw = fs.readFileSync(SESSION_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { v?: number; iv?: string; tag?: string; data?: string };
    if (parsed.v !== 1 || !parsed.iv || !parsed.tag || !parsed.data) return;

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');

    const restored = JSON.parse(decrypted) as Record<string, MetaSessionEntry>;
    const now = Date.now();
    for (const [sid, entry] of Object.entries(restored)) {
      if (
        entry &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > now &&
        Array.isArray(entry.accounts) &&
        entry.accounts.length > 0
      ) {
        sessions.set(sid, entry);
      }
    }
  } catch (err) {
    console.warn('Unable to restore encrypted Meta session store:', err instanceof Error ? err.message : err);
  }
}

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  // Allow localhost:3000 during local development when APP_URL is unset
  if (!process.env['APP_URL'] && originHeader === 'http://localhost:3000') return true;
  return false;
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function getWebhookUrl(): string {
  return `${getAppUrl()}/api/webhooks/instagram`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string | undefined,
): boolean {
  if (!rawBody || !signatureHeader || !appSecret) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return timingSafeEqualString(signatureHeader, expected);
}

export function createOAuthState(provider: OAuthProviderMode = 'instagram'): {
  state: string;
  nonce: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    provider,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; provider: OAuthProviderMode } {
  if (!incomingState || !cookieNonce) return { valid: false, provider: 'instagram' };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false, provider: 'instagram' };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false, provider: entry.provider };
  return {
    valid: timingSafeEqualString(entry.nonceHash, sha256Hex(cookieNonce)),
    provider: entry.provider,
  };
}

export function saveMetaSession(
  sessionId: string,
  entry: Omit<MetaSessionEntry, 'expiresAt'>,
): void {
  ensureMetaSessionsLoaded();
  const now = Date.now();
  for (const [key, item] of sessions.entries()) {
    if (item.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    ...entry,
    expiresAt: now + SESSION_TTL_MS,
  });
  persistSessionsToDisk();
}

export function mergeMetaSessionAccounts(
  existingSessionId: string | undefined,
  incomingAccounts: ConnectedInstagramAccount[],
  userAccessToken: string,
): {
  sessionId: string;
  activeAccount: ConnectedInstagramAccount;
  accounts: ConnectedInstagramAccount[];
} {
  ensureMetaSessionsLoaded();
  const existing = existingSessionId ? getMetaSession(existingSessionId) : null;
  const sessionId = existing && existingSessionId
    ? existingSessionId
    : crypto.randomBytes(32).toString('hex');

  const mergedById = new Map<string, ConnectedInstagramAccount>();
  if (existing) {
    for (const acc of existing.accounts) {
      mergedById.set(acc.igAccountId, acc);
    }
  }
  for (const acc of incomingAccounts) {
    mergedById.set(acc.igAccountId, acc);
  }

  const accounts = Array.from(mergedById.values());
  const activeAccount = incomingAccounts[0] || accounts[0];

  saveMetaSession(sessionId, {
    userAccessToken,
    accounts,
    activeAccountId: activeAccount.igAccountId,
  });

  return { sessionId, activeAccount, accounts };
}

export function getMetaSession(sessionId: string | undefined): MetaSessionEntry | null {
  ensureMetaSessionsLoaded();
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    persistSessionsToDisk();
    return null;
  }
  return entry;
}

export function getMostRecentActiveMetaAccount(): ConnectedInstagramAccount | null {
  ensureMetaSessionsLoaded();
  const now = Date.now();
  let latest: MetaSessionEntry | null = null;
  for (const entry of sessions.values()) {
    if (entry.expiresAt <= now) continue;
    if (!latest || entry.expiresAt > latest.expiresAt) {
      latest = entry;
    }
  }
  if (!latest) return null;
  return (
    latest.accounts.find((acc) => acc.igAccountId === latest.activeAccountId) ||
    latest.accounts[0] ||
    null
  );
}

export function findConnectedMetaAccountById(
  igAccountId: string | undefined,
): ConnectedInstagramAccount | null {
  if (!igAccountId) return null;
  ensureMetaSessionsLoaded();
  const now = Date.now();
  for (const entry of sessions.values()) {
    if (entry.expiresAt <= now) continue;
    const match = entry.accounts.find(
      (acc: ConnectedInstagramAccount) => acc.igAccountId === igAccountId,
    );
    if (match) return match;
  }
  return null;
}

export function getAllConnectedMetaAccounts(): ConnectedInstagramAccount[] {
  ensureMetaSessionsLoaded();
  const now = Date.now();
  const byId = new Map<string, ConnectedInstagramAccount>();
  for (const entry of sessions.values()) {
    if (entry.expiresAt <= now) continue;
    for (const acc of entry.accounts) {
      if (acc.igAccountId && acc.pageAccessToken) {
        byId.set(acc.igAccountId, acc);
      }
    }
  }
  return Array.from(byId.values());
}

export function updateActiveMetaAccount(
  sessionId: string,
  igAccountId: string,
): ConnectedInstagramAccount | null {
  const session = getMetaSession(sessionId);
  if (!session) return null;
  const match = session.accounts.find((acc) => acc.igAccountId === igAccountId);
  if (!match) return null;
  session.activeAccountId = match.igAccountId;
  persistSessionsToDisk();
  return match;
}

export function removeMetaAccountFromSession(
  sessionId: string,
  igAccountId: string,
): {
  removed: boolean;
  activeAccount: ConnectedInstagramAccount | null;
  accounts: ConnectedInstagramAccount[];
} {
  const session = getMetaSession(sessionId);
  if (!session) {
    return { removed: false, activeAccount: null, accounts: [] };
  }
  const nextAccounts = session.accounts.filter((acc) => acc.igAccountId !== igAccountId);
  if (nextAccounts.length === session.accounts.length) {
    const current =
      session.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
      session.accounts[0] ||
      null;
    return { removed: false, activeAccount: current, accounts: session.accounts };
  }

  if (nextAccounts.length === 0) {
    sessions.delete(sessionId);
    persistSessionsToDisk();
    return { removed: true, activeAccount: null, accounts: [] };
  }

  session.accounts = nextAccounts;
  const activeStillExists = nextAccounts.some((acc) => acc.igAccountId === session.activeAccountId);
  if (!activeStillExists) {
    session.activeAccountId = nextAccounts[0].igAccountId;
  }
  persistSessionsToDisk();
  const activeAccount =
    nextAccounts.find((acc) => acc.igAccountId === session.activeAccountId) || nextAccounts[0];
  return { removed: true, activeAccount, accounts: nextAccounts };
}

export function deleteMetaSession(sessionId: string | undefined): void {
  ensureMetaSessionsLoaded();
  if (sessionId) {
    sessions.delete(sessionId);
    persistSessionsToDisk();
  }
}

export function sanitizeAccountForClient(acc: ConnectedInstagramAccount) {
  return {
    igAccountId: acc.igAccountId,
    username: acc.username,
    name: acc.name,
    accountType: acc.accountType,
    profilePictureUrl: acc.profilePictureUrl,
    followersCount: acc.followersCount,
    mediaCount: acc.mediaCount,
    pageId: acc.pageId,
    pageName: acc.pageName,
  };
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Instagram Professional account connected. This window will close automatically.'
    : 'Connection could not be completed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Sheru Auto Reply — Meta OAuth</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; padding: 32px; color: #0f172a; background: #f8fafc; }
      p { max-width: 420px; line-height: 1.5; font-size: 14px; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
