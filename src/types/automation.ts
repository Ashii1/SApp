import type { Timestamp } from 'firebase/firestore';

export type DefaultReplyMode = 'all' | 'keywords' | 'off';
export type RuleScope = 'global' | 'media';
export type RuleMediaType = 'ALL' | 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM';
export type TriggerType = 'keywords' | 'all_comments';
export type KeywordMatchType = 'contains' | 'exact' | 'starts_with';
export type ReplyStatus =
  | 'replied'
  | 'skipped_duplicate'
  | 'skipped_disabled'
  | 'skipped_no_match'
  | 'skipped_own'
  | 'failed';
export type LogSource = 'webhook' | 'simulator' | 'manual';

// Verbatim schema constants synchronized with firebase-blueprint.json & firestore.rules
export const SCHEMA_LIMITS = {
  ID_MAX_LENGTH: 128,
  ID_PATTERN: /^[a-zA-Z0-9_\-]+$/,
  RULE_NAME_MAX: 120,
  MEDIA_CAPTION_MAX: 300,
  MEDIA_THUMBNAIL_MAX: 1024,
  KEYWORDS_MAX_COUNT: 25,
  KEYWORD_MAX_LENGTH: 80,
  REPLY_TEXT_MAX: 1000,
  COMMENT_TEXT_MAX: 2200,
  USERNAME_MAX: 100,
  ERROR_MESSAGE_MAX: 500,
  PRIORITY_MIN: 1,
  PRIORITY_MAX: 100,
  DELAY_MIN: 0,
  DELAY_MAX: 300,
  WINDOW_HOURS_MIN: 0,
  WINDOW_HOURS_MAX: 8760,
  RATE_LIMIT_MIN: 0,
  RATE_LIMIT_MAX: 200,
} as const;

export interface WorkspaceSettings {
  ownerId: string;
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
  igAccountId: string;
  igUsername: string;
  igAccountType: string;
  igProfilePictureUrl: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface AccountConfig {
  ownerId: string;
  igAccountId: string;
  igUsername: string;
  automationEnabled: boolean;
  defaultMode: DefaultReplyMode;
  defaultReplyTemplate: string;
  preventDuplicates: boolean;
  dedupePerUserPerPost: boolean;
  replyDelaySeconds: number;
  ignoreOwnComments: boolean;
  replyWindowHours?: number;
  maxRepliesPerHour: number;
  blockedKeywords: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface AutomationRule {
  id: string;
  ownerId: string;
  igAccountId?: string;
  igUsername?: string;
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
  hitCount: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ReplyLogEntry {
  id: string;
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
  createdAt?: Timestamp;
}

export interface InstagramAccountSummary {
  igAccountId: string;
  username: string;
  name: string;
  accountType: string;
  profilePictureUrl: string;
  followersCount: number;
  mediaCount: number;
  pageId: string;
  pageName: string;
}

export interface MetaAuthStatus {
  configured: {
    metaAppId: boolean;
    metaAppSecret: boolean;
    webhookVerifyToken: boolean;
    metaLoginConfigId?: boolean;
    metaAppIdValid?: boolean;
    metaAppSecretValid?: boolean;
  };
  connected: boolean;
  account: InstagramAccountSummary | null;
  accounts: InstagramAccountSummary[];
  callbackUrl: string;
  webhookUrl: string;
  webhookStats: {
    totalReceived: number;
    lastWebhookAtIso: string | null;
    dedupeCacheSize: number;
    activeRulesLoaded: number;
    repliesLastHour?: number;
    replyWindowHours?: number;
    lastScanAtIso?: string | null;
    pendingScheduledReplies?: number;
    automationEnabled?: boolean;
  };
}

export interface InstagramMediaItem {
  id: string;
  caption: string;
  mediaType: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM';
  thumbnailUrl: string;
  permalink: string;
  timestamp: string;
  commentsCount: number;
  likeCount: number;
}

export interface PendingWebhookEvent {
  id: string;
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
  source: 'webhook' | 'manual';
  errorMessage: string;
  createdAtIso: string;
}

export interface SimulationResult {
  event: {
    commentId: string;
    mediaId: string;
    mediaType: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM' | 'UNKNOWN';
    mediaCaption: string;
    commenterUsername: string;
    commentText: string;
  };
  decision: {
    shouldReply: boolean;
    status: ReplyStatus;
    matchedRuleId: string;
    matchedRuleName: string;
    matchedKeyword: string;
    replyText: string;
    reason: string;
  };
}
