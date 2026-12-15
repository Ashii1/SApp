import {
  SCHEMA_LIMITS,
  type DefaultReplyMode,
  type KeywordMatchType,
  type LogSource,
  type ReplyStatus,
  type RuleMediaType,
  type RuleScope,
  type TriggerType,
} from '../types/automation';

export function sanitizeId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, SCHEMA_LIMITS.ID_MAX_LENGTH);
  return cleaned || `id_${Date.now()}`;
}

export function sanitizeString(raw: string | undefined | null, maxLen: number): string {
  return String(raw ?? '').trim().slice(0, maxLen);
}

export function sanitizeKeywords(rawList: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const cleaned = item.trim().slice(0, SCHEMA_LIMITS.KEYWORD_MAX_LENGTH);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= SCHEMA_LIMITS.KEYWORDS_MAX_COUNT) break;
  }
  return out;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function isValidSafeUrl(url: string): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface RuleDraftInput {
  name: string;
  scope: RuleScope;
  mediaId: string;
  mediaCaption: string;
  mediaType: RuleMediaType;
  mediaThumbnailUrl: string;
  triggerType: TriggerType;
  matchType: KeywordMatchType;
  keywords: string[];
  replyText: string;
  priority: number;
  enabled: boolean;
}

export function validateAndSanitizeRuleDraft(input: RuleDraftInput): {
  valid: boolean;
  error?: string;
  sanitized?: RuleDraftInput;
} {
  const name = sanitizeString(input.name, SCHEMA_LIMITS.RULE_NAME_MAX);
  if (!name) {
    return { valid: false, error: 'Rule name is required.' };
  }

  const replyText = sanitizeString(input.replyText, SCHEMA_LIMITS.REPLY_TEXT_MAX);
  if (!replyText) {
    return { valid: false, error: 'Reply message cannot be empty.' };
  }

  const keywords = sanitizeKeywords(input.keywords);
  if (input.triggerType === 'keywords' && keywords.length === 0) {
    return { valid: false, error: 'Add at least one trigger keyword, or switch trigger to Every comment.' };
  }

  const mediaId =
    input.scope === 'media'
      ? sanitizeString(input.mediaId, SCHEMA_LIMITS.ID_MAX_LENGTH)
      : '';
  if (input.scope === 'media' && !mediaId) {
    return { valid: false, error: 'Select a Reel/Post or enter a valid Instagram Media ID.' };
  }

  const mediaThumbnailUrl = isValidSafeUrl(input.mediaThumbnailUrl)
    ? input.mediaThumbnailUrl.slice(0, SCHEMA_LIMITS.MEDIA_THUMBNAIL_MAX)
    : '';

  return {
    valid: true,
    sanitized: {
      name,
      scope: input.scope === 'media' ? 'media' : 'global',
      mediaId,
      mediaCaption: sanitizeString(input.mediaCaption, SCHEMA_LIMITS.MEDIA_CAPTION_MAX),
      mediaType: input.mediaType,
      mediaThumbnailUrl,
      triggerType: input.triggerType === 'all_comments' ? 'all_comments' : 'keywords',
      matchType: input.matchType,
      keywords: input.triggerType === 'keywords' ? keywords : [],
      replyText,
      priority: clampNumber(input.priority, SCHEMA_LIMITS.PRIORITY_MIN, SCHEMA_LIMITS.PRIORITY_MAX),
      enabled: Boolean(input.enabled),
    },
  };
}

export function sanitizeSettingsPatch(patch: {
  automationEnabled: boolean;
  defaultMode: DefaultReplyMode;
  defaultReplyTemplate: string;
  preventDuplicates: boolean;
  dedupePerUserPerPost: boolean;
  replyDelaySeconds: number;
  ignoreOwnComments: boolean;
  replyWindowHours?: number;
  maxRepliesPerHour?: number;
  blockedKeywords?: string[];
}) {
  return {
    automationEnabled: Boolean(patch.automationEnabled),
    defaultMode: patch.defaultMode,
    defaultReplyTemplate: sanitizeString(patch.defaultReplyTemplate, SCHEMA_LIMITS.REPLY_TEXT_MAX),
    preventDuplicates: Boolean(patch.preventDuplicates),
    dedupePerUserPerPost: Boolean(patch.dedupePerUserPerPost),
    replyDelaySeconds: clampNumber(
      patch.replyDelaySeconds,
      SCHEMA_LIMITS.DELAY_MIN,
      SCHEMA_LIMITS.DELAY_MAX,
    ),
    ignoreOwnComments: Boolean(patch.ignoreOwnComments),
    replyWindowHours: clampNumber(
      patch.replyWindowHours ?? 24,
      SCHEMA_LIMITS.WINDOW_HOURS_MIN,
      SCHEMA_LIMITS.WINDOW_HOURS_MAX,
    ),
    maxRepliesPerHour: clampNumber(
      patch.maxRepliesPerHour ?? 40,
      SCHEMA_LIMITS.RATE_LIMIT_MIN,
      SCHEMA_LIMITS.RATE_LIMIT_MAX,
    ),
    blockedKeywords: sanitizeKeywords(patch.blockedKeywords ?? []),
  };
}

const VALID_LOG_MEDIA_TYPES = new Set(['REELS', 'VIDEO', 'IMAGE', 'CAROUSEL_ALBUM', 'UNKNOWN']);
const VALID_LOG_STATUSES = new Set([
  'replied',
  'skipped_duplicate',
  'skipped_disabled',
  'skipped_no_match',
  'skipped_own',
  'failed',
]);

export function sanitizeReplyLogPayload(input: {
  ownerId: string;
  igAccountId?: string;
  igUsername?: string;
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
  source: LogSource;
  errorMessage: string;
}) {
  const safeMediaType = VALID_LOG_MEDIA_TYPES.has(input.mediaType) ? input.mediaType : 'UNKNOWN';
  const safeStatus = VALID_LOG_STATUSES.has(input.status) ? input.status : 'failed';
  const safeSource: LogSource =
    input.source === 'simulator'
      ? 'simulator'
      : input.source === 'manual'
        ? 'manual'
        : 'webhook';
  const base = {
    ownerId: input.ownerId,
    commentId: sanitizeString(input.commentId, SCHEMA_LIMITS.ID_MAX_LENGTH) || `c_${Date.now()}`,
    mediaId: sanitizeString(input.mediaId, SCHEMA_LIMITS.ID_MAX_LENGTH),
    mediaType: safeMediaType,
    mediaCaption: sanitizeString(input.mediaCaption, SCHEMA_LIMITS.MEDIA_CAPTION_MAX),
    commenterUsername:
      sanitizeString(String(input.commenterUsername ?? '').replace(/^@+/, ''), SCHEMA_LIMITS.USERNAME_MAX) ||
      'instagram_user',
    commentText: sanitizeString(input.commentText, SCHEMA_LIMITS.COMMENT_TEXT_MAX),
    matchedRuleId: sanitizeString(input.matchedRuleId, SCHEMA_LIMITS.ID_MAX_LENGTH),
    matchedRuleName: sanitizeString(input.matchedRuleName, SCHEMA_LIMITS.RULE_NAME_MAX),
    matchedKeyword: sanitizeString(input.matchedKeyword, SCHEMA_LIMITS.USERNAME_MAX),
    replyText: sanitizeString(input.replyText, SCHEMA_LIMITS.REPLY_TEXT_MAX),
    replyId: sanitizeString(input.replyId, SCHEMA_LIMITS.ID_MAX_LENGTH),
    status: safeStatus,
    source: safeSource,
    errorMessage: sanitizeString(input.errorMessage, SCHEMA_LIMITS.ERROR_MESSAGE_MAX),
  };
  return {
    ...base,
    ...(input.igAccountId
      ? { igAccountId: sanitizeString(input.igAccountId, SCHEMA_LIMITS.ID_MAX_LENGTH) }
      : {}),
    ...(input.igUsername
      ? {
          igUsername: sanitizeString(
            String(input.igUsername).replace(/^@+/, ''),
            SCHEMA_LIMITS.USERNAME_MAX,
          ),
        }
      : {}),
  };
}
