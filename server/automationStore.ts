import fs from 'fs';
import path from 'path';
import type { EngineRule, EngineSettings, ReplyStatus } from './ruleEngine.ts';
import type { ConnectedInstagramAccount } from './oauthHelpers.ts';

const MAX_PROCESSED_COMMENTS = 5000;
const MAX_PERSISTED_IDS = 1500;
const MAX_PENDING_EVENTS = 500;
const ONE_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_ACCOUNT_BUCKET = 'default';
const CONFIG_STORE_PATH = path.resolve(process.cwd(), '.data', 'automation-config.json');

export interface PendingWebhookLog {
  id: string;
  igAccountId: string;
  igUsername: string;
  commentId: string;
  mediaId: string;
  mediaType: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM' | 'UNKNOWN';
  mediaCaption: string;
  commenterUsername: string;
  commentText: string;
  matchedRuleId: string;
  matchedRuleName: string;
  matchedKeyword: string;
  replyText: string;
  replyId: string;
  status: ReplyStatus;
  source: 'webhook' | 'manual';
  errorMessage: string;
  createdAtIso: string;
}

export interface AccountAutomationState {
  igAccountId: string;
  settings: EngineSettings;
  rules: EngineRule[];
  configFingerprint: string;
  runVersion: number;
  scheduledReplyTimers: Set<ReturnType<typeof setTimeout>>;
  processedCommentIds: Set<string>;
  processedUserMediaKeys: Set<string>;
  seenSkippedCommentIds: Set<string>;
  scanInProgress: boolean;
  lastScanAtIso: string | null;
  pendingScheduledReplies: number;
  spamCooldownUntil: number;
  failedCommentCooldownUntil: Map<string, number>;
  hourlyReplyTimestamps: number[];
}

interface AutomationRuntimeState {
  accounts: Map<string, AccountAutomationState>;
  activeIgAccount: ConnectedInstagramAccount | null;
  pendingLogs: PendingWebhookLog[];
  lastWebhookAtIso: string | null;
  totalWebhooksReceived: number;
}

const defaultSettings: EngineSettings = {
  automationEnabled: false,
  defaultMode: 'keywords',
  defaultReplyTemplate: 'Thanks for commenting, {username}! Check your DMs or bio link for details.',
  preventDuplicates: true,
  dedupePerUserPerPost: false,
  replyDelaySeconds: 0,
  ignoreOwnComments: true,
  replyWindowHours: 24,
  maxRepliesPerHour: 40,
  blockedKeywords: [],
  igAccountId: '',
  igUsername: '',
};

function computeConfigFingerprint(settings: EngineSettings, rules: EngineRule[]): string {
  const normalizedSettings = {
    automationEnabled: Boolean(settings.automationEnabled),
    defaultMode: settings.defaultMode,
    defaultReplyTemplate: settings.defaultReplyTemplate,
    preventDuplicates: Boolean(settings.preventDuplicates),
    dedupePerUserPerPost: Boolean(settings.dedupePerUserPerPost),
    replyDelaySeconds: settings.replyDelaySeconds,
    ignoreOwnComments: Boolean(settings.ignoreOwnComments),
    replyWindowHours: settings.replyWindowHours ?? 24,
    maxRepliesPerHour: settings.maxRepliesPerHour ?? 40,
    blockedKeywords: [...(settings.blockedKeywords || [])].sort(),
  };
  const normalizedRules = rules
    .map((r) => ({
      id: r.id,
      scope: r.scope,
      mediaId: r.mediaId,
      mediaType: r.mediaType,
      triggerType: r.triggerType,
      matchType: r.matchType,
      keywords: r.keywords,
      replyText: r.replyText,
      priority: r.priority,
      enabled: r.enabled,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify({ s: normalizedSettings, r: normalizedRules });
}

function createAccountState(
  igAccountId: string,
  settings?: Partial<EngineSettings>,
  rules?: EngineRule[],
  persisted?: {
    processedCommentIds?: string[];
    processedUserMediaKeys?: string[];
    seenSkippedCommentIds?: string[];
  },
): AccountAutomationState {
  const mergedSettings: EngineSettings = {
    ...defaultSettings,
    ...(settings || {}),
    replyWindowHours:
      typeof settings?.replyWindowHours === 'number' && Number.isFinite(settings.replyWindowHours)
        ? Math.max(0, Math.min(8760, Math.round(settings.replyWindowHours)))
        : 24,
    igAccountId: settings?.igAccountId || (igAccountId === DEFAULT_ACCOUNT_BUCKET ? '' : igAccountId),
  };
  const mergedRules = Array.isArray(rules) ? rules.slice(0, 200) : [];

  return {
    igAccountId,
    settings: mergedSettings,
    rules: mergedRules,
    configFingerprint: computeConfigFingerprint(mergedSettings, mergedRules),
    runVersion: 1,
    scheduledReplyTimers: new Set<ReturnType<typeof setTimeout>>(),
    processedCommentIds: new Set<string>(
      Array.isArray(persisted?.processedCommentIds)
        ? persisted.processedCommentIds.filter((x) => typeof x === 'string' && x.length > 0).slice(-MAX_PERSISTED_IDS)
        : [],
    ),
    processedUserMediaKeys: new Set<string>(
      Array.isArray(persisted?.processedUserMediaKeys)
        ? persisted.processedUserMediaKeys.filter((x) => typeof x === 'string' && x.length > 0).slice(-MAX_PERSISTED_IDS)
        : [],
    ),
    seenSkippedCommentIds: new Set<string>(
      Array.isArray(persisted?.seenSkippedCommentIds)
        ? persisted.seenSkippedCommentIds.filter((x) => typeof x === 'string' && x.length > 0).slice(-MAX_PERSISTED_IDS)
        : [],
    ),
    scanInProgress: false,
    lastScanAtIso: null,
    pendingScheduledReplies: 0,
    spamCooldownUntil: 0,
    failedCommentCooldownUntil: new Map<string, number>(),
    hourlyReplyTimestamps: [],
  };
}

function normalizeBucketKey(igAccountId?: string | null): string {
  const trimmed = (igAccountId || '').trim();
  return trimmed || DEFAULT_ACCOUNT_BUCKET;
}

function loadPersistedAccounts(): Map<string, AccountAutomationState> {
  const map = new Map<string, AccountAutomationState>();
  try {
    if (!fs.existsSync(CONFIG_STORE_PATH)) return map;
    const raw = fs.readFileSync(CONFIG_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as {
      version?: number;
      accounts?: Record<
        string,
        {
          settings?: Partial<EngineSettings>;
          rules?: EngineRule[];
          processedCommentIds?: string[];
          processedUserMediaKeys?: string[];
          seenSkippedCommentIds?: string[];
        }
      >;
      // v1 legacy single-account shape
      settings?: Partial<EngineSettings>;
      rules?: EngineRule[];
    };
    if (!parsed || typeof parsed !== 'object') return map;

    if (parsed.version === 2 && parsed.accounts && typeof parsed.accounts === 'object') {
      for (const [key, value] of Object.entries(parsed.accounts)) {
        if (!value || typeof value !== 'object') continue;
        const bucketKey = normalizeBucketKey(key);
        map.set(
          bucketKey,
          createAccountState(bucketKey, value.settings, value.rules, {
            processedCommentIds: value.processedCommentIds,
            processedUserMediaKeys: value.processedUserMediaKeys,
            seenSkippedCommentIds: value.seenSkippedCommentIds,
          }),
        );
      }
      return map;
    }

    // Seamless v1 -> v2 migration
    if (parsed.settings || parsed.rules) {
      const legacyId = normalizeBucketKey(parsed.settings?.igAccountId);
      map.set(legacyId, createAccountState(legacyId, parsed.settings, parsed.rules));
    }
  } catch {
    // Ignore malformed persisted file
  }
  return map;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function savePersistedAccountsNow(accounts: Map<string, AccountAutomationState>): void {
  try {
    const dir = path.dirname(CONFIG_STORE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const serialized: Record<
      string,
      {
        settings: EngineSettings;
        rules: EngineRule[];
        processedCommentIds: string[];
        processedUserMediaKeys: string[];
        seenSkippedCommentIds: string[];
      }
    > = {};
    for (const [key, state] of accounts.entries()) {
      serialized[key] = {
        settings: state.settings,
        rules: state.rules,
        processedCommentIds: Array.from(state.processedCommentIds).slice(-MAX_PERSISTED_IDS),
        processedUserMediaKeys: Array.from(state.processedUserMediaKeys).slice(-MAX_PERSISTED_IDS),
        seenSkippedCommentIds: Array.from(state.seenSkippedCommentIds).slice(-MAX_PERSISTED_IDS),
      };
    }
    const tmp = `${CONFIG_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, accounts: serialized }), { mode: 0o600 });
    fs.renameSync(tmp, CONFIG_STORE_PATH);
  } catch {
    // Non-fatal if container filesystem is read-only
  }
}

export function schedulePersistAccounts(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    savePersistedAccountsNow(automationRuntime.accounts);
  }, 1500);
}

const globalRuntime = globalThis as typeof globalThis & {
  __sheruAutomationRuntimeV2?: AutomationRuntimeState;
};

function createInitialRuntime(): AutomationRuntimeState {
  return {
    accounts: loadPersistedAccounts(),
    activeIgAccount: null,
    pendingLogs: [],
    lastWebhookAtIso: null,
    totalWebhooksReceived: 0,
  };
}

export const automationRuntime: AutomationRuntimeState = (globalRuntime.__sheruAutomationRuntimeV2 ??=
  createInitialRuntime());

export function getAccountRuntime(igAccountId?: string | null): AccountAutomationState {
  const key = normalizeBucketKey(igAccountId || automationRuntime.activeIgAccount?.igAccountId);
  let state = automationRuntime.accounts.get(key);
  if (!state) {
    // If migrating from default bucket to the very first real connected account and no other account exists
    if (
      key !== DEFAULT_ACCOUNT_BUCKET &&
      automationRuntime.accounts.size === 1 &&
      automationRuntime.accounts.has(DEFAULT_ACCOUNT_BUCKET)
    ) {
      const fallback = automationRuntime.accounts.get(DEFAULT_ACCOUNT_BUCKET)!;
      automationRuntime.accounts.delete(DEFAULT_ACCOUNT_BUCKET);
      fallback.igAccountId = key;
      fallback.settings.igAccountId = key;
      automationRuntime.accounts.set(key, fallback);
      savePersistedAccountsNow(automationRuntime.accounts);
      return fallback;
    }
    state = createAccountState(key);
    automationRuntime.accounts.set(key, state);
  }
  return state;
}

export function registerAccountTimer(
  igAccountId: string | undefined | null,
  timer: ReturnType<typeof setTimeout>,
): void {
  const state = getAccountRuntime(igAccountId);
  state.scheduledReplyTimers.add(timer);
}

export function unregisterAccountTimer(
  igAccountId: string | undefined | null,
  timer: ReturnType<typeof setTimeout>,
): void {
  const state = getAccountRuntime(igAccountId);
  state.scheduledReplyTimers.delete(timer);
}

/**
 * Immediately halts every queued delayed reply timer and bumps runVersion so any
 * in-flight scan for this account exits before touching Instagram again.
 */
export function cancelAccountPendingActivity(igAccountId?: string | null): void {
  const state = getAccountRuntime(igAccountId);
  state.runVersion += 1;
  for (const timer of state.scheduledReplyTimers) {
    clearTimeout(timer);
  }
  state.scheduledReplyTimers.clear();
  state.pendingScheduledReplies = 0;

  // Drop any stale skipped_disabled logs for this account so turning off never clutters Comments with "Paused" rows
  const targetId = state.igAccountId === DEFAULT_ACCOUNT_BUCKET ? '' : state.igAccountId;
  if (targetId) {
    automationRuntime.pendingLogs = automationRuntime.pendingLogs.filter(
      (item) => !(item.igAccountId === targetId && item.status === 'skipped_disabled'),
    );
  }
}

export function syncAccountAutomationConfig(
  igAccountId: string | undefined | null,
  params: {
    settings: Partial<EngineSettings>;
    rules: EngineRule[];
    recentCommentIds?: string[];
    recentUserMediaKeys?: string[];
    recentSeenCommentIds?: string[];
  },
): AccountAutomationState {
  const state = getAccountRuntime(igAccountId);
  const prevTemplate = state.settings.defaultReplyTemplate;
  const prevEnabled = state.settings.automationEnabled;

  const nextSettings: EngineSettings = {
    ...state.settings,
    ...params.settings,
    replyWindowHours:
      typeof params.settings.replyWindowHours === 'number' &&
      Number.isFinite(params.settings.replyWindowHours)
        ? Math.max(0, Math.min(8760, Math.round(params.settings.replyWindowHours)))
        : state.settings.replyWindowHours ?? 24,
    igAccountId:
      params.settings.igAccountId ||
      (state.igAccountId === DEFAULT_ACCOUNT_BUCKET ? '' : state.igAccountId),
  };
  const nextRules = params.rules.slice(0, 200);
  const nextFingerprint = computeConfigFingerprint(nextSettings, nextRules);
  const configChanged = nextFingerprint !== state.configFingerprint;

  state.settings = nextSettings;
  state.rules = nextRules;
  state.configFingerprint = nextFingerprint;

  // Immediately stop & cancel all queued timers when auto-reply is turned OFF
  if (!nextSettings.automationEnabled) {
    if (prevEnabled || state.scheduledReplyTimers.size > 0 || state.pendingScheduledReplies > 0) {
      cancelAccountPendingActivity(state.igAccountId);
    }
  } else if (configChanged) {
    // Only clear skipped-comment memory when rules/settings ACTUALLY changed (prevents re-logging loops!)
    state.seenSkippedCommentIds.clear();
  }

  if (
    typeof params.settings.defaultReplyTemplate === 'string' &&
    params.settings.defaultReplyTemplate !== prevTemplate
  ) {
    state.spamCooldownUntil = 0;
    state.failedCommentCooldownUntil.clear();
  }

  if (Array.isArray(params.recentCommentIds)) {
    for (const id of params.recentCommentIds) {
      if (typeof id === 'string' && id.length > 0 && id.length <= 200) {
        recordAccountProcessedComment(state.igAccountId, id, '', false);
      }
    }
  }
  if (Array.isArray(params.recentUserMediaKeys)) {
    for (const key of params.recentUserMediaKeys) {
      if (typeof key === 'string' && key.length > 0 && key.length <= 256) {
        state.processedUserMediaKeys.add(key);
      }
    }
  }
  if (Array.isArray(params.recentSeenCommentIds) && !configChanged) {
    for (const id of params.recentSeenCommentIds) {
      if (typeof id === 'string' && id.length > 0 && id.length <= 128) {
        if (state.seenSkippedCommentIds.size < MAX_PROCESSED_COMMENTS) {
          state.seenSkippedCommentIds.add(id);
        }
      }
    }
  }

  if (configChanged) {
    savePersistedAccountsNow(automationRuntime.accounts);
  } else {
    schedulePersistAccounts();
  }

  return state;
}

export function setActiveWebhookAccount(account: ConnectedInstagramAccount | null) {
  automationRuntime.activeIgAccount = account;
  if (account) {
    const state = getAccountRuntime(account.igAccountId);
    state.settings.igAccountId = account.igAccountId;
    state.settings.igUsername = account.username;
  }
}

export function recordAccountProcessedComment(
  igAccountId: string | undefined | null,
  commentId: string,
  userMediaKey: string,
  persist = true,
) {
  const state = getAccountRuntime(igAccountId);
  if (commentId) {
    if (state.processedCommentIds.size >= MAX_PROCESSED_COMMENTS) {
      const oldest = state.processedCommentIds.values().next().value;
      if (oldest) state.processedCommentIds.delete(oldest);
    }
    state.processedCommentIds.add(commentId);
  }
  if (userMediaKey) {
    if (state.processedUserMediaKeys.size >= MAX_PROCESSED_COMMENTS) {
      const oldestKey = state.processedUserMediaKeys.values().next().value;
      if (oldestKey) state.processedUserMediaKeys.delete(oldestKey);
    }
    state.processedUserMediaKeys.add(userMediaKey);
  }
  if (persist) {
    schedulePersistAccounts();
  }
}

export function recordAccountSeenSkippedComment(
  igAccountId: string | undefined | null,
  commentId: string,
): void {
  const state = getAccountRuntime(igAccountId);
  if (!commentId) return;
  if (state.seenSkippedCommentIds.size >= MAX_PROCESSED_COMMENTS) {
    const oldest = state.seenSkippedCommentIds.values().next().value;
    if (oldest) state.seenSkippedCommentIds.delete(oldest);
  }
  state.seenSkippedCommentIds.add(commentId);
  schedulePersistAccounts();
}

function pruneHourlyTimestamps(state: AccountAutomationState): void {
  const cutoff = Date.now() - ONE_HOUR_MS;
  while (state.hourlyReplyTimestamps.length > 0 && state.hourlyReplyTimestamps[0] < cutoff) {
    state.hourlyReplyTimestamps.shift();
  }
}

export function getAccountHourlyCount(igAccountId?: string | null): number {
  const state = getAccountRuntime(igAccountId);
  pruneHourlyTimestamps(state);
  return state.hourlyReplyTimestamps.length;
}

export function canAccountSendHourlyReply(igAccountId?: string | null): {
  allowed: boolean;
  sentLastHour: number;
  limit: number;
} {
  const state = getAccountRuntime(igAccountId);
  pruneHourlyTimestamps(state);
  const rawLimit = state.settings.maxRepliesPerHour;
  const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? Math.max(0, rawLimit) : 40;
  const sentLastHour = state.hourlyReplyTimestamps.length;
  if (limit === 0) {
    return { allowed: true, sentLastHour, limit: 0 };
  }
  return {
    allowed: sentLastHour < limit,
    sentLastHour,
    limit,
  };
}

export function recordAccountReplySent(igAccountId?: string | null): void {
  const state = getAccountRuntime(igAccountId);
  pruneHourlyTimestamps(state);
  state.hourlyReplyTimestamps.push(Date.now());
}

export function enqueueWebhookLog(log: PendingWebhookLog) {
  // Prevent duplicate identical comment+status entries sitting in the pending queue simultaneously
  const duplicatePending = automationRuntime.pendingLogs.some(
    (item) =>
      item.igAccountId === log.igAccountId &&
      item.commentId === log.commentId &&
      item.status === log.status,
  );
  if (duplicatePending) return;

  automationRuntime.pendingLogs.unshift(log);
  if (automationRuntime.pendingLogs.length > MAX_PENDING_EVENTS) {
    automationRuntime.pendingLogs.length = MAX_PENDING_EVENTS;
  }
}

export function acknowledgeWebhookLogs(ids: string[]) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const idSet = new Set(ids);
  automationRuntime.pendingLogs = automationRuntime.pendingLogs.filter((item) => !idSet.has(item.id));
}
