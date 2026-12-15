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

export interface EngineSettings {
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
}

export interface EngineRule {
  id: string;
  name: string;
  scope: RuleScope;
  mediaId: string;
  mediaCaption: string;
  mediaType: RuleMediaType;
  triggerType: TriggerType;
  matchType: KeywordMatchType;
  keywords: string[];
  replyText: string;
  priority: number;
  enabled: boolean;
}

export interface IncomingCommentEvent {
  commentId: string;
  mediaId: string;
  mediaType: 'REELS' | 'VIDEO' | 'IMAGE' | 'CAROUSEL_ALBUM' | 'UNKNOWN';
  mediaCaption: string;
  commenterId: string;
  commenterUsername: string;
  commentText: string;
}

export interface EvaluationDecision {
  shouldReply: boolean;
  status: ReplyStatus;
  matchedRuleId: string;
  matchedRuleName: string;
  matchedKeyword: string;
  replyText: string;
  reason: string;
}

function normalizeText(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, ' ');
}

function matchKeyword(
  commentText: string,
  keywords: string[],
  matchType: KeywordMatchType,
): string | null {
  const normalizedComment = normalizeText(commentText);
  if (!normalizedComment) return null;

  for (const rawKeyword of keywords) {
    const keyword = normalizeText(rawKeyword);
    if (!keyword) continue;

    if (matchType === 'exact') {
      if (normalizedComment === keyword) return rawKeyword.trim();
    } else if (matchType === 'starts_with') {
      if (normalizedComment.startsWith(keyword)) return rawKeyword.trim();
    } else {
      // 'contains' — match standalone phrase or substring cleanly
      if (normalizedComment.includes(keyword)) return rawKeyword.trim();
    }
  }
  return null;
}

export function renderReplyTemplate(template: string, commenterUsername: string): string {
  const safeUser = commenterUsername.replace(/^@+/, '').trim() || 'there';
  const variants = template
    .split(/\r?\n---\r?\n|\s*\|\s*/)
    .map((v) => v.trim())
    .filter(Boolean);
  let chosen = template;
  if (variants.length > 1) {
    let hash = 0;
    for (let i = 0; i < safeUser.length; i += 1) {
      hash = (hash * 31 + safeUser.charCodeAt(i)) >>> 0;
    }
    chosen = variants[hash % variants.length];
  }
  return chosen
    .replace(/\{username\}/gi, `@${safeUser}`)
    .replace(/\{handle\}/gi, safeUser)
    .trim()
    .slice(0, 1000);
}

export function normalizeReplyFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/@[a-z0-9._]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

export function buildReplyDedupKey(commentId: string, replyText: string): string {
  const fp = normalizeReplyFingerprint(replyText);
  return fp ? `${commentId}::${fp}` : commentId;
}

function matchesMediaType(ruleMediaType: RuleMediaType, incomingMediaType: string): boolean {
  if (ruleMediaType === 'ALL') return true;
  if (incomingMediaType === 'UNKNOWN') return true;
  if (ruleMediaType === 'REELS' && incomingMediaType === 'VIDEO') return true;
  if (ruleMediaType === 'VIDEO' && incomingMediaType === 'REELS') return true;
  return ruleMediaType === incomingMediaType;
}

export function getLockedSelectedMediaIds(rules: EngineRule[]): string[] {
  const ids = rules
    .filter(
      (r) =>
        r.enabled &&
        r.replyText.trim().length > 0 &&
        r.scope === 'media' &&
        r.mediaId.trim().length > 0,
    )
    .map((r) => r.mediaId.trim());
  return Array.from(new Set(ids));
}

export function evaluateCommentAutomation(params: {
  event: IncomingCommentEvent;
  settings: EngineSettings;
  rules: EngineRule[];
  processedCommentIds: Set<string>;
  processedUserMediaKeys: Set<string>;
}): EvaluationDecision {
  const { event, settings, rules, processedCommentIds, processedUserMediaKeys } = params;

  // 1. Master automation switch
  if (!settings.automationEnabled) {
    return {
      shouldReply: false,
      status: 'skipped_disabled',
      matchedRuleId: '',
      matchedRuleName: '',
      matchedKeyword: '',
      replyText: '',
      reason: 'Global automation is currently paused.',
    };
  }

  // 2. Ignore comments authored by the connected Instagram account itself
  if (settings.ignoreOwnComments) {
    const ownIdMatch =
      Boolean(settings.igAccountId) &&
      Boolean(event.commenterId) &&
      settings.igAccountId === event.commenterId;
    const ownUserMatch =
      Boolean(settings.igUsername) &&
      normalizeText(settings.igUsername) === normalizeText(event.commenterUsername.replace(/^@/, ''));
    if (ownIdMatch || ownUserMatch) {
      return {
        shouldReply: false,
        status: 'skipped_own',
        matchedRuleId: '',
        matchedRuleName: '',
        matchedKeyword: '',
        replyText: '',
        reason: 'Ignored comment authored by your own Instagram account.',
      };
    }
  }

  // 2b. Blocked / spam keywords filter (never reply to spam/excluded words)
  if (Array.isArray(settings.blockedKeywords) && settings.blockedKeywords.length > 0) {
    const blockedMatch = matchKeyword(event.commentText, settings.blockedKeywords, 'contains');
    if (blockedMatch) {
      return {
        shouldReply: false,
        status: 'skipped_no_match',
        matchedRuleId: '',
        matchedRuleName: 'Spam Filter',
        matchedKeyword: blockedMatch,
        replyText: '',
        reason: `Skipped: comment contained blocked keyword "${blockedMatch}".`,
      };
    }
  }

  // 3. Duplicate prevention
  if (settings.preventDuplicates && processedCommentIds.has(event.commentId)) {
    return {
      shouldReply: false,
      status: 'skipped_duplicate',
      matchedRuleId: '',
      matchedRuleName: '',
      matchedKeyword: '',
      replyText: '',
      reason: `Duplicate prevented: comment ${event.commentId} was already processed.`,
    };
  }

  const userMediaKey = `${event.mediaId}:${normalizeText(event.commenterUsername)}`;
  if (settings.dedupePerUserPerPost && event.mediaId && processedUserMediaKeys.has(userMediaKey)) {
    return {
      shouldReply: false,
      status: 'skipped_duplicate',
      matchedRuleId: '',
      matchedRuleName: '',
      matchedKeyword: '',
      replyText: '',
      reason: `Duplicate prevented: @${event.commenterUsername} already received a reply on this post.`,
    };
  }

  const activeRules = rules
    .filter((r) => r.enabled && r.replyText.trim().length > 0)
    .sort((a, b) => a.priority - b.priority);

  const finalizeMatch = (candidate: EvaluationDecision): EvaluationDecision => {
    const replyFp = normalizeReplyFingerprint(candidate.replyText);
    const commentFp = normalizeReplyFingerprint(event.commentText);
    if (
      replyFp.length >= 20 &&
      commentFp.length >= 20 &&
      (commentFp === replyFp ||
        commentFp.includes(replyFp.slice(0, 40)) ||
        replyFp.includes(commentFp.slice(0, 40)))
    ) {
      return {
        shouldReply: false,
        status: 'skipped_duplicate',
        matchedRuleId: candidate.matchedRuleId,
        matchedRuleName: candidate.matchedRuleName,
        matchedKeyword: candidate.matchedKeyword,
        replyText: '',
        reason: 'Skipped: comment text itself already matches this reply message.',
      };
    }

    if (
      settings.preventDuplicates &&
      processedCommentIds.has(buildReplyDedupKey(event.commentId, candidate.replyText))
    ) {
      return {
        shouldReply: false,
        status: 'skipped_duplicate',
        matchedRuleId: candidate.matchedRuleId,
        matchedRuleName: candidate.matchedRuleName,
        matchedKeyword: candidate.matchedKeyword,
        replyText: '',
        reason: `Duplicate prevented: this reply was already posted on comment ${event.commentId}.`,
      };
    }

    return candidate;
  };

  const activeMediaRules = activeRules.filter(
    (r) => r.scope === 'media' && r.mediaId.trim().length > 0,
  );
  const lockedSelectedIds = getLockedSelectedMediaIds(activeRules);
  const lockedToSelectedMediaOnly = lockedSelectedIds.length > 0;

  // 4. Per-Reel / Per-Post rules take highest priority
  if (event.mediaId) {
    const mediaRules = activeMediaRules.filter((r) => r.mediaId.trim() === event.mediaId.trim());

    // 4a. Per-post keyword rules first
    for (const rule of mediaRules.filter((r) => r.triggerType === 'keywords')) {
      const kw = matchKeyword(event.commentText, rule.keywords, rule.matchType);
      if (kw) {
        return finalizeMatch({
          shouldReply: true,
          status: 'replied',
          matchedRuleId: rule.id,
          matchedRuleName: rule.name,
          matchedKeyword: kw,
          replyText: renderReplyTemplate(rule.replyText, event.commenterUsername),
          reason: `Matched post-specific keyword "${kw}" on rule "${rule.name}".`,
        });
      }
    }

    // 4b. Per-post all-comments rule next
    const mediaAllRule = mediaRules.find((r) => r.triggerType === 'all_comments');
    if (mediaAllRule) {
      return finalizeMatch({
        shouldReply: true,
        status: 'replied',
        matchedRuleId: mediaAllRule.id,
        matchedRuleName: mediaAllRule.name,
        matchedKeyword: '',
        replyText: renderReplyTemplate(mediaAllRule.replyText, event.commenterUsername),
        reason: `Matched post-specific all-comments rule "${mediaAllRule.name}".`,
      });
    }
  }

  // Strict Selected-Post-Only Lock:
  // Whenever ANY specific Reel/Post rule is enabled, NEVER reply on unselected posts
  // (never fall through to global rules or workspace defaultMode='all').
  if (lockedToSelectedMediaOnly) {
    const isOnSelectedMedia = Boolean(event.mediaId) && lockedSelectedIds.includes(event.mediaId.trim());
    return {
      shouldReply: false,
      status: 'skipped_no_match',
      matchedRuleId: '',
      matchedRuleName: '',
      matchedKeyword: '',
      replyText: '',
      reason: isOnSelectedMedia
        ? 'Comment on your selected Reel/Post did not match its keyword filter.'
        : `Skipped: auto-reply is locked strictly to your selected Reel/Post only (ID: ${lockedSelectedIds.join(', ')}).`,
    };
  }

  // 5. Global rules (filtered by mediaType)
  const globalRules = activeRules.filter(
    (r) => r.scope === 'global' && matchesMediaType(r.mediaType, event.mediaType),
  );

  // 5a. Global keyword rules
  for (const rule of globalRules.filter((r) => r.triggerType === 'keywords')) {
    const kw = matchKeyword(event.commentText, rule.keywords, rule.matchType);
    if (kw) {
      return finalizeMatch({
        shouldReply: true,
        status: 'replied',
        matchedRuleId: rule.id,
        matchedRuleName: rule.name,
        matchedKeyword: kw,
        replyText: renderReplyTemplate(rule.replyText, event.commenterUsername),
        reason: `Matched global keyword "${kw}" on rule "${rule.name}".`,
      });
    }
  }

  // 5b. Global all-comments rule
  const globalAllRule = globalRules.find((r) => r.triggerType === 'all_comments');
  if (globalAllRule) {
    return finalizeMatch({
      shouldReply: true,
      status: 'replied',
      matchedRuleId: globalAllRule.id,
      matchedRuleName: globalAllRule.name,
      matchedKeyword: '',
      replyText: renderReplyTemplate(globalAllRule.replyText, event.commenterUsername),
      reason: `Matched global all-comments rule "${globalAllRule.name}".`,
    });
  }

  // 6. Workspace default fallback ("Reply to every comment")
  if (settings.defaultMode === 'all' && settings.defaultReplyTemplate.trim().length > 0) {
    return finalizeMatch({
      shouldReply: true,
      status: 'replied',
      matchedRuleId: 'default_all',
      matchedRuleName: 'Default Reply (All Comments)',
      matchedKeyword: '',
      replyText: renderReplyTemplate(settings.defaultReplyTemplate, event.commenterUsername),
      reason: 'Matched default workspace all-comments reply template.',
    });
  }

  // Build specific diagnostic reason so the user immediately sees why it did not match
  let reason = 'No keyword or all-comments rule matched this comment.';
  if (settings.defaultMode === 'all' && !settings.defaultReplyTemplate.trim()) {
    reason =
      'Default mode is set to "Every comment", but the default reply message is empty. Add a reply message in Overview and click Save Settings.';
  } else {
    const otherMediaRules = activeRules.filter(
      (r) => r.scope === 'media' && r.mediaId && r.mediaId !== event.mediaId,
    );
    const mismatchedTypeGlobalAll = activeRules.filter(
      (r) =>
        r.scope === 'global' &&
        r.triggerType === 'all_comments' &&
        !matchesMediaType(r.mediaType, event.mediaType),
    );
    if (mismatchedTypeGlobalAll.length > 0) {
      reason = `Your all-comments rule only targets ${mismatchedTypeGlobalAll.map((r) => r.mediaType).join(', ')}, but this post is ${event.mediaType}. Edit the rule and set Content type filter to "All content".`;
    } else if (otherMediaRules.length > 0 && globalRules.length === 0) {
      reason = `Your active rule only targets a different post (ID: ${otherMediaRules[0].mediaId}), not this post (ID: ${event.mediaId || 'unknown'}).`;
    } else if (activeRules.length === 0) {
      reason = `No enabled rules exist and default mode is "${settings.defaultMode}". Select "Every comment" in Overview and click Save Settings, or enable a rule.`;
    }
  }

  return {
    shouldReply: false,
    status: 'skipped_no_match',
    matchedRuleId: '',
    matchedRuleName: '',
    matchedKeyword: '',
    replyText: '',
    reason,
  };
}
