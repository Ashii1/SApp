import type {
  AutomationRule,
  InstagramAccountSummary,
  InstagramMediaItem,
  MetaAuthStatus,
  PendingWebhookEvent,
  SimulationResult,
  WorkspaceSettings,
} from '../types/automation';

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchMetaAuthStatus(): Promise<MetaAuthStatus> {
  const res = await fetch('/api/auth/status', { credentials: 'include' });
  return parseJsonResponse<MetaAuthStatus>(res);
}

export async function fetchMetaAuthUrl(
  mode: 'unified' | 'instagram' | 'facebook' = 'unified',
  configId?: string,
): Promise<{ url: string }> {
  const params = new URLSearchParams({ mode });
  if (configId && configId.trim()) {
    params.set('configId', configId.trim());
  }
  const res = await fetch(`/api/auth/url?${params.toString()}`, {
    credentials: 'include',
  });
  return parseJsonResponse<{ url: string }>(res);
}

export async function selectMetaAccount(
  igAccountId: string,
): Promise<{ account: InstagramAccountSummary }> {
  const res = await fetch('/api/auth/select-account', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ igAccountId }),
  });
  return parseJsonResponse<{ account: InstagramAccountSummary }>(res);
}

export async function removeMetaAccount(
  igAccountId: string,
): Promise<{ account: InstagramAccountSummary | null; accounts: InstagramAccountSummary[] }> {
  const res = await fetch('/api/auth/remove-account', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ igAccountId }),
  });
  return parseJsonResponse<{
    account: InstagramAccountSummary | null;
    accounts: InstagramAccountSummary[];
  }>(res);
}

export async function disconnectMetaAccount(): Promise<void> {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export async function fetchInstagramMedia(): Promise<InstagramMediaItem[]> {
  const res = await fetch('/api/instagram/media', { credentials: 'include' });
  const data = await parseJsonResponse<{ items: InstagramMediaItem[] }>(res);
  return data.items;
}

export interface BatchCommentResult {
  posted: Array<{ index: number; message: string; commentId: string }>;
  failed: Array<{ index: number; message: string; error: string }>;
}

export async function postBatchCommentsOnMedia(
  mediaId: string,
  comments: string[],
  delaySeconds = 8,
): Promise<BatchCommentResult> {
  const res = await fetch(`/api/instagram/media/${encodeURIComponent(mediaId)}/comments`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ comments, delaySeconds }),
  });
  return parseJsonResponse<BatchCommentResult>(res);
}

export interface ScanCommentsSummary {
  paused?: boolean;
  replyWindowHours?: number;
  cutoffIso?: string;
  scannedPosts: number;
  scannedComments: number;
  skippedOlderThanWindow?: number;
  replied: number;
  scheduled?: number;
  skippedOwn: number;
  skippedDisabled: number;
  skippedNoMatch: number;
  skippedDuplicate: number;
  failed: number;
  errors: string[];
}

export async function scanInstagramCommentsNow(mediaId?: string): Promise<ScanCommentsSummary> {
  const res = await fetch('/api/instagram/scan-comments', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mediaId ? { mediaId } : {}),
  });
  return parseJsonResponse<ScanCommentsSummary>(res);
}

export interface DiagnoseReplyResult {
  ok: boolean;
  provider: string;
  grantedScopes: string[];
  targetComment: { id: string; username: string; text: string; mediaId: string } | null;
  message: string;
  replyId?: string;
  error?: string;
}

export async function diagnoseInstagramReply(message: string): Promise<DiagnoseReplyResult> {
  const res = await fetch('/api/instagram/diagnose-reply', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  return parseJsonResponse<DiagnoseReplyResult>(res);
}

export async function sendManualInstagramReply(payload: {
  commentId: string;
  message: string;
  mediaId?: string;
  commenterUsername?: string;
}): Promise<{ ok: boolean; replyId: string; igAccountId: string; igUsername: string }> {
  const res = await fetch('/api/instagram/reply-comment', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<{
    ok: boolean;
    replyId: string;
    igAccountId: string;
    igUsername: string;
  }>(res);
}

export async function syncEngineToServer(params: {
  settings: WorkspaceSettings;
  rules: AutomationRule[];
  recentCommentIds: string[];
  recentUserMediaKeys: string[];
  recentSeenCommentIds?: string[];
}): Promise<{
  synced: boolean;
  igAccountId?: string;
  activeRuleCount: number;
  dedupeCacheSize: number;
  repliesLastHour?: number;
  replyWindowHours?: number;
  pendingScheduledReplies?: number;
}> {
  const res = await fetch('/api/automation/sync', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<{
    synced: boolean;
    igAccountId?: string;
    activeRuleCount: number;
    dedupeCacheSize: number;
    repliesLastHour?: number;
    replyWindowHours?: number;
    pendingScheduledReplies?: number;
  }>(res);
}

export async function simulateIncomingComment(payload: {
  igAccountId?: string;
  commentId?: string;
  commenterUsername: string;
  commentText: string;
  mediaId?: string;
  mediaType?: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM';
  mediaCaption?: string;
}): Promise<SimulationResult> {
  const res = await fetch('/api/automation/simulate', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<SimulationResult>(res);
}

export async function fetchPendingWebhookEvents(): Promise<{
  events: PendingWebhookEvent[];
  stats: {
    totalReceived: number;
    lastWebhookAtIso: string | null;
    dedupeCacheSize: number;
    repliesLastHour?: number;
    replyWindowHours?: number;
    lastScanAtIso?: string | null;
    pendingScheduledReplies?: number;
    automationEnabled?: boolean;
  };
}> {
  const res = await fetch('/api/webhooks/events', { credentials: 'include' });
  return parseJsonResponse(res);
}

export async function ackPendingWebhookEvents(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const res = await fetch('/api/webhooks/events/ack', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}
