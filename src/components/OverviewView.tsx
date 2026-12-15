import { useEffect, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  PauseCircle,
  Pencil,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { simulateIncomingComment } from '../lib/api';
import { SCHEMA_LIMITS } from '../types/automation';
import type {
  AutomationRule,
  DefaultReplyMode,
  InstagramMediaItem,
  MetaAuthStatus,
  ReplyLogEntry,
  SimulationResult,
  WorkspaceSettings,
} from '../types/automation';

interface OverviewViewProps {
  settings: WorkspaceSettings;
  rules: AutomationRule[];
  logs: ReplyLogEntry[];
  metaStatus: MetaAuthStatus | null;
  mediaItems: InstagramMediaItem[];
  onSaveSettings: (patch: {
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
  }) => Promise<void>;
  onSelectSingleMedia: (media: InstagramMediaItem, customReplyText?: string) => Promise<boolean>;
  onUnlockAllMedia: () => Promise<void>;
  onUpdateSelectedMediaReplyText: (rule: AutomationRule, nextReplyText: string) => Promise<boolean>;
  onEditRule: (rule: AutomationRule) => void;
  onToggleRule: (rule: AutomationRule) => Promise<void>;
  onRecordSimulationLog: (entry: Omit<ReplyLogEntry, 'id' | 'ownerId' | 'createdAt'>) => Promise<void>;
  onOpenNewRule: () => void;
  onNavigate: (tab: 'rules' | 'media' | 'comments' | 'replies' | 'setup') => void;
}

function formatLogTime(entry: ReplyLogEntry): string {
  const date = entry.createdAt?.toDate ? entry.createdAt.toDate() : null;
  if (!date) return 'Just now';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatMediaUploadTime(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatWindowShort(hours: number): string {
  if (hours <= 0) return 'All time (1 yr)';
  if (hours < 24) return `Last ${hours}h`;
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `Last ${days} day${days === 1 ? '' : 's'}`;
  }
  return `Last ${hours} hours`;
}

function formatCutoffDateTime(hours: number): string {
  if (hours <= 0) return 'up to 1 year ago';
  const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);
  return cutoff.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function StatusLabel({ status }: { status: ReplyLogEntry['status'] }) {
  if (status === 'replied') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Replied
      </span>
    );
  }
  if (status === 'skipped_duplicate') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        Already replied
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
      <PauseCircle className="w-3.5 h-3.5 shrink-0" />
      {status === 'skipped_disabled'
        ? 'Paused'
        : status === 'skipped_own'
          ? 'Own comment'
          : 'Skipped'}
    </span>
  );
}

export function OverviewView({
  settings,
  rules,
  logs,
  metaStatus,
  mediaItems,
  onSaveSettings,
  onSelectSingleMedia,
  onUnlockAllMedia,
  onUpdateSelectedMediaReplyText,
  onEditRule,
  onToggleRule,
  onRecordSimulationLog,
  onOpenNewRule,
  onNavigate,
}: OverviewViewProps) {
  const [defaultMode, setDefaultMode] = useState<DefaultReplyMode>(settings.defaultMode);
  const [defaultTemplate, setDefaultTemplate] = useState(settings.defaultReplyTemplate);
  const [preventDuplicates, setPreventDuplicates] = useState(settings.preventDuplicates);
  const [dedupePerUserPerPost, setDedupePerUserPerPost] = useState(settings.dedupePerUserPerPost);
  const [ignoreOwnComments, setIgnoreOwnComments] = useState(settings.ignoreOwnComments);
  const [replyDelaySeconds, setReplyDelaySeconds] = useState(settings.replyDelaySeconds);
  const [replyWindowHours, setReplyWindowHours] = useState(settings.replyWindowHours ?? 24);
  const [maxRepliesPerHour, setMaxRepliesPerHour] = useState(settings.maxRepliesPerHour ?? 40);
  const [blockedKeywordsInput, setBlockedKeywordsInput] = useState(
    (settings.blockedKeywords || []).join(', '),
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [switchingTarget, setSwitchingTarget] = useState(false);
  const [selectedPostReplyDraft, setSelectedPostReplyDraft] = useState('');
  const [savingSelectedReply, setSavingSelectedReply] = useState(false);

  // Collapsible optional sample tester (keeps Home clean and uncluttered)
  const [testerOpen, setTesterOpen] = useState(false);
  const [simUser, setSimUser] = useState('ananya_k');
  const [simComment, setSimComment] = useState('Hey! Can you share the link?');
  const [simMediaId, setSimMediaId] = useState('');
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  useEffect(() => {
    setDefaultMode(settings.defaultMode);
    setDefaultTemplate(settings.defaultReplyTemplate);
    setPreventDuplicates(settings.preventDuplicates);
    setDedupePerUserPerPost(settings.dedupePerUserPerPost);
    setIgnoreOwnComments(settings.ignoreOwnComments);
    setReplyDelaySeconds(settings.replyDelaySeconds);
    setReplyWindowHours(settings.replyWindowHours ?? 24);
    setMaxRepliesPerHour(settings.maxRepliesPerHour ?? 40);
    setBlockedKeywordsInput((settings.blockedKeywords || []).join(', '));
  }, [settings]);

  const parsedBlockedKeywords = blockedKeywordsInput
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .slice(0, SCHEMA_LIMITS.KEYWORDS_MAX_COUNT);

  const savedBlockedJoined = (settings.blockedKeywords || []).join(',').toLowerCase();
  const currentBlockedJoined = parsedBlockedKeywords.join(',').toLowerCase();

  const isDirty =
    defaultMode !== settings.defaultMode ||
    defaultTemplate !== settings.defaultReplyTemplate ||
    preventDuplicates !== settings.preventDuplicates ||
    dedupePerUserPerPost !== settings.dedupePerUserPerPost ||
    ignoreOwnComments !== settings.ignoreOwnComments ||
    replyDelaySeconds !== settings.replyDelaySeconds ||
    replyWindowHours !== (settings.replyWindowHours ?? 24) ||
    maxRepliesPerHour !== (settings.maxRepliesPerHour ?? 40) ||
    currentBlockedJoined !== savedBlockedJoined;

  const activeMediaRules = rules.filter(
    (r) => r.scope === 'media' && r.enabled && r.mediaId.trim().length > 0,
  );
  const lockedToSelectedMediaOnly = activeMediaRules.length > 0;
  const primaryMediaRule = activeMediaRules[0] || null;
  const activeRulesCount = rules.filter((r) => r.enabled).length;
  const repliesSentCount = logs.filter((l) => l.status === 'replied').length;
  const duplicatesBlockedCount = logs.filter((l) => l.status === 'skipped_duplicate').length;
  const repliesLastHour = metaStatus?.webhookStats?.repliesLastHour ?? 0;
  const pendingScheduledReplies = metaStatus?.webhookStats?.pendingScheduledReplies ?? 0;
  const lastScanAtIso = metaStatus?.webhookStats?.lastScanAtIso ?? null;

  useEffect(() => {
    if (primaryMediaRule) {
      setSelectedPostReplyDraft(primaryMediaRule.replyText);
    }
  }, [primaryMediaRule?.id, primaryMediaRule?.replyText]);

  const handleTargetPostDropdownChange = async (value: string) => {
    setSwitchingTarget(true);
    try {
      if (!value) {
        await onUnlockAllMedia();
      } else {
        const media = mediaItems.find((m) => m.id === value);
        if (media) {
          await onSelectSingleMedia(media, defaultTemplate);
        }
      }
    } finally {
      setSwitchingTarget(false);
    }
  };

  const handleSaveSelectedPostReply = async () => {
    if (!primaryMediaRule || !selectedPostReplyDraft.trim()) return;
    setSavingSelectedReply(true);
    try {
      await onUpdateSelectedMediaReplyText(primaryMediaRule, selectedPostReplyDraft);
    } finally {
      setSavingSelectedReply(false);
    }
  };

  const handleSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await onSaveSettings({
        automationEnabled: settings.automationEnabled,
        defaultMode,
        defaultReplyTemplate: defaultTemplate,
        preventDuplicates,
        dedupePerUserPerPost,
        replyDelaySeconds,
        ignoreOwnComments,
        replyWindowHours,
        maxRepliesPerHour,
        blockedKeywords: parsedBlockedKeywords,
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRunSimulator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simComment.trim()) return;
    setSimRunning(true);
    setSimError(null);
    try {
      const selectedMedia = mediaItems.find((m) => m.id === simMediaId);
      const result = await simulateIncomingComment({
        igAccountId: settings.igAccountId || undefined,
        commentId: `sim_${Date.now()}`,
        commenterUsername: simUser.trim() || 'viewer_handle',
        commentText: simComment.trim(),
        mediaId: simMediaId.trim(),
        mediaType: selectedMedia?.mediaType || 'REELS',
        mediaCaption: selectedMedia?.caption || '',
      });
      setSimResult(result);
      await onRecordSimulationLog({
        commentId: result.event.commentId,
        mediaId: result.event.mediaId,
        mediaType: result.event.mediaType,
        mediaCaption: result.event.mediaCaption,
        commenterUsername: result.event.commenterUsername,
        commentText: result.event.commentText,
        matchedRuleId: result.decision.matchedRuleId,
        matchedRuleName: result.decision.matchedRuleName,
        matchedKeyword: result.decision.matchedKeyword,
        replyText: result.decision.replyText,
        replyId: result.decision.shouldReply ? `sim_reply_${Date.now()}` : '',
        status: result.decision.status,
        source: 'simulator',
        errorMessage: result.decision.shouldReply ? '' : result.decision.reason,
      });
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Unable to evaluate comment.');
    } finally {
      setSimRunning(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Clean Single-Surface Summary Bar (No card clutter) */}
      <section
        aria-label="Workspace summary"
        className="bg-white border border-slate-200/90 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-100"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">Auto-Reply</p>
          <p
            className={`font-display text-xl font-semibold mt-1 ${
              settings.automationEnabled ? 'text-emerald-700' : 'text-slate-900'
            }`}
          >
            {settings.automationEnabled ? 'Running' : 'Stopped'}
          </p>
          <p className="text-xs text-slate-500 mt-1 truncate font-mono tabular-nums">
            {!settings.automationEnabled
              ? 'Not fetching comments'
              : pendingScheduledReplies > 0
                ? `Newest first · ${pendingScheduledReplies} queued`
                : `Newest first · ${formatWindowShort(settings.replyWindowHours ?? 24)}`}
          </p>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Replies Sent</p>
          <p className="font-mono tabular-nums text-xl font-semibold text-slate-900 mt-1">
            {repliesSentCount}
          </p>
          <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
            <span className="font-mono tabular-nums">
              {maxRepliesPerHour > 0
                ? `${repliesLastHour}/${maxRepliesPerHour} this hr`
                : `${duplicatesBlockedCount} skipped`}
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onNavigate('replies')}
              className="font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2"
            >
              View replies
            </button>
          </div>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Active Rules</p>
          <p className="font-mono tabular-nums text-xl font-semibold text-slate-900 mt-1">
            {activeRulesCount}
            <span className="text-sm font-normal text-slate-400"> / {rules.length}</span>
          </p>
          <button
            type="button"
            onClick={() => onNavigate('rules')}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2 mt-1"
          >
            Manage rules
          </button>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Instagram</p>
          <p className="font-display text-lg font-semibold text-slate-900 mt-1 truncate">
            {metaStatus?.connected && metaStatus.account
              ? `@${metaStatus.account.username}`
              : settings.igUsername
                ? `@${settings.igUsername}`
                : 'Not connected'}
          </p>
          <button
            type="button"
            onClick={() => onNavigate('setup')}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2 mt-1"
          >
            {metaStatus?.connected ? 'Connection settings' : 'Connect account'}
          </button>
        </div>
      </section>

      {/* Main Focal Card: Simple Auto-Reply Setup */}
      <form
        onSubmit={handleSettingsSubmit}
        className="bg-white border border-slate-200/90 rounded-xl divide-y divide-slate-100"
      >
        {/* Step 1: Which Reels receive replies */}
        <div className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                1. Active Reels &amp; Posts
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {lockedToSelectedMediaOnly
                  ? 'Only the selected Reel(s) below receive auto-replies. All other posts are ignored.'
                  : 'Choose one or more Reels to reply on, or leave open for all posts.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('media')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {lockedToSelectedMediaOnly ? 'Add / Pick Reels' : 'Pick a Reel'}
              </button>
              <button
                type="button"
                onClick={onOpenNewRule}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
              >
                New Keyword Rule
              </button>
            </div>
          </div>

          {mediaItems.length > 0 && (
            <div className="max-w-2xl">
              <label htmlFor="overview-target-post-select" className="sr-only">
                Quick-select target Reel
              </label>
              <select
                id="overview-target-post-select"
                disabled={switchingTarget}
                value={activeMediaRules.length === 1 && primaryMediaRule ? primaryMediaRule.mediaId : ''}
                onChange={(e) => void handleTargetPostDropdownChange(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none disabled:opacity-60"
              >
                <option value="">
                  {activeMediaRules.length > 1
                    ? `${activeMediaRules.length} Reels selected — choose one here to switch to 1 Reel only`
                    : 'All Reels & Posts (entire profile)'}
                </option>
                {mediaItems.map((item, idx) => (
                  <option key={item.id} value={item.id}>
                    #{idx + 1} · {item.caption ? item.caption.slice(0, 64) : `Reel ${item.id.slice(-6)}`} ({item.commentsCount} comments)
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Active Selected Reels List (Clean rows with hairline dividers, no nested cards) */}
          {lockedToSelectedMediaOnly && (
            <div className="divide-y divide-slate-100 border-t border-slate-100 pt-2">
              {activeMediaRules.map((rule) => {
                const matchedMedia = mediaItems.find((m) => m.id === rule.mediaId);
                return (
                  <div
                    key={rule.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span className="font-medium text-slate-900 truncate">{rule.name}</span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {matchedMedia?.timestamp
                            ? formatMediaUploadTime(matchedMedia.timestamp)
                            : `ID ${rule.mediaId.slice(-6)}`}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 truncate pl-5">
                        Reply: “{rule.replyText}”
                      </p>
                    </div>
                    <div className="flex items-center gap-3 pl-5 sm:pl-0 shrink-0">
                      <button
                        type="button"
                        onClick={() => onEditRule(rule)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit Reply
                      </button>
                      <button
                        type="button"
                        onClick={() => void onToggleRule(rule)}
                        className="text-xs font-medium text-slate-500 hover:text-amber-700 whitespace-nowrap"
                      >
                        Pause
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick inline reply editor when exactly 1 Reel is selected */}
          {activeMediaRules.length === 1 && primaryMediaRule && (
            <div className="pt-2 space-y-2 max-w-2xl">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="selected-post-reply-text"
                  className="text-xs font-medium text-slate-700"
                >
                  Reply message for this Reel
                </label>
                <button
                  type="button"
                  disabled={
                    savingSelectedReply ||
                    selectedPostReplyDraft.trim() === primaryMediaRule.replyText.trim() ||
                    !selectedPostReplyDraft.trim()
                  }
                  onClick={() => void handleSaveSelectedPostReply()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-40 transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingSelectedReply ? 'Saving…' : 'Save Reply'}
                </button>
              </div>
              <textarea
                id="selected-post-reply-text"
                rows={2}
                maxLength={SCHEMA_LIMITS.REPLY_TEXT_MAX}
                value={selectedPostReplyDraft}
                onChange={(e) => setSelectedPostReplyDraft(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <p className="text-xs text-slate-500">
                Use <span className="font-mono text-slate-700">{'{username}'}</span> to tag the commenter. Separate reply variations with <span className="font-mono text-slate-700">|</span> to rotate messages naturally.
              </p>
            </div>
          )}
        </div>

        {/* Step 2: Default Reply Mode (only relevant when no specific Reels are locked) */}
        {!lockedToSelectedMediaOnly && (
          <div className="p-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                2. Default Reply Behavior
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose whether to reply to every comment or only when a keyword rule matches.
              </p>
            </div>

            <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-lg gap-1">
              {(
                [
                  { id: 'keywords', label: 'Keywords only' },
                  { id: 'all', label: 'Every comment' },
                  { id: 'off', label: 'Rules only' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setDefaultMode(opt.id);
                    void onSaveSettings({
                      automationEnabled: settings.automationEnabled,
                      defaultMode: opt.id,
                      defaultReplyTemplate: defaultTemplate,
                      preventDuplicates,
                      dedupePerUserPerPost,
                      replyDelaySeconds,
                      ignoreOwnComments,
                      replyWindowHours,
                      maxRepliesPerHour,
                      blockedKeywords: parsedBlockedKeywords,
                    });
                  }}
                  className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    defaultMode === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {defaultMode === 'all' && (
              <div className="space-y-1.5 max-w-2xl">
                <label htmlFor="default-template" className="block text-xs font-medium text-slate-700">
                  Default reply message
                </label>
                <textarea
                  id="default-template"
                  rows={2}
                  maxLength={SCHEMA_LIMITS.REPLY_TEXT_MAX}
                  value={defaultTemplate}
                  onChange={(e) => setDefaultTemplate(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <p className="text-xs text-slate-500">
                  Supports <span className="font-mono text-slate-700">{'{username}'}</span> placeholder.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Step 2b: Reply Order, Time Window & Pause Behavior */}
        <div className="p-6 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="space-y-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  How Replies Process
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Predictable, one-way processing with built-in loop protection.
                </p>
              </div>
              <dl className="space-y-2.5 text-xs">
                <div className="flex items-start gap-2.5">
                  <ArrowDownWideNarrow className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                  <div>
                    <dt className="font-medium text-slate-900">Newest comments first → older</dt>
                    <dd className="text-slate-500 mt-0.5">
                      Comments are sorted by timestamp descending on every check — never picked randomly.
                    </dd>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                  <div>
                    <dt className="font-medium text-slate-900">
                      {settings.automationEnabled
                        ? 'Active — checking every 15s'
                        : 'Stopped completely (Auto-Reply Off)'}
                    </dt>
                    <dd className="text-slate-500 mt-0.5">
                      {settings.automationEnabled ? (
                        <>
                          {pendingScheduledReplies > 0
                            ? `${pendingScheduledReplies} delayed ${pendingScheduledReplies === 1 ? 'reply' : 'replies'} queued in newest-first order.`
                            : 'Listening for new comments and auto-replying within your time window.'}
                          {lastScanAtIso ? (
                            <span className="block font-mono tabular-nums text-[11px] text-slate-400 mt-0.5">
                              Last checked: {formatMediaUploadTime(lastScanAtIso)}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        'No comments are fetched, queued, or logged while turned off. Turn Auto-Reply On to resume.'
                      )}
                    </dd>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <dt className="font-medium text-slate-900">No reply loops</dt>
                    <dd className="text-slate-500 mt-0.5">
                      Replied and skipped comments are remembered across restarts, and comments you already replied to are always skipped.
                    </dd>
                  </div>
                </div>
              </dl>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Max Comment Age (Hours)
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-600">
                  {formatWindowShort(replyWindowHours)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {[
                  { value: 6, label: '6h' },
                  { value: 24, label: '24h' },
                  { value: 48, label: '48h' },
                  { value: 168, label: '7 days' },
                  { value: 720, label: '30 days' },
                  { value: 0, label: 'All time' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setReplyWindowHours(opt.value)}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      replyWindowHours === opt.value
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                <div className="inline-flex items-center gap-1.5">
                  <input
                    id="reply-window-hours"
                    aria-label="Custom max comment age in hours"
                    type="number"
                    min={0}
                    max={8760}
                    value={replyWindowHours}
                    onChange={(e) => setReplyWindowHours(Math.max(0, Math.min(8760, Number(e.target.value) || 0)))}
                    className="w-20 px-2.5 py-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                  <span className="text-xs text-slate-500">hrs</span>
                </div>
              </div>

              <div className="pt-1 text-xs text-slate-600 leading-relaxed">
                {replyWindowHours > 0 ? (
                  <>
                    Will reply to comments posted from{' '}
                    <span className="font-mono tabular-nums font-medium text-slate-900">
                      {formatCutoffDateTime(replyWindowHours)}
                    </span>{' '}
                    onward (newest first). Comments older than{' '}
                    <span className="font-mono tabular-nums font-medium text-slate-900">
                      {replyWindowHours}h
                    </span>{' '}
                    are ignored.
                  </>
                ) : (
                  <>
                    Will reply to all unprocessed comments up to{' '}
                    <span className="font-mono tabular-nums font-medium text-slate-900">
                      1 year old
                    </span>{' '}
                    (newest first).
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Step 3: Safety Controls, Spam Filter & Reply Pace */}
        <div className="p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Duplicate Protection
              </h2>
              <label className="flex items-center gap-2.5 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={preventDuplicates}
                  onChange={(e) => setPreventDuplicates(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-slate-900"
                />
                Never reply twice to the same comment
              </label>
              <label className="flex items-center gap-2.5 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={dedupePerUserPerPost}
                  onChange={(e) => setDedupePerUserPerPost(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-slate-900"
                />
                Limit to one reply per person per Reel
              </label>
              <label className="flex items-center gap-2.5 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={ignoreOwnComments}
                  onChange={(e) => setIgnoreOwnComments(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-slate-900"
                />
                Ignore my own comments
              </label>
            </div>

            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Reply Delay
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {[0, 5, 10, 15, 30].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setReplyDelaySeconds(sec)}
                    className={`px-3 py-2 text-xs font-mono tabular-nums rounded-lg border transition-colors ${
                      replyDelaySeconds === sec
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
                <input
                  id="reply-delay"
                  aria-label="Custom reply delay in seconds"
                  type="number"
                  min={0}
                  max={300}
                  value={replyDelaySeconds}
                  onChange={(e) => setReplyDelaySeconds(Number(e.target.value))}
                  className="w-20 px-2.5 py-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <p className="text-xs text-slate-500">
                A 5s–15s delay keeps replies looking natural and avoids Instagram spam limits.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-5 border-t border-slate-100">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Hourly Safety Limit
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {repliesLastHour} sent in last 60m
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { value: 20, label: '20 / hr' },
                  { value: 40, label: '40 / hr' },
                  { value: 60, label: '60 / hr' },
                  { value: 0, label: 'Unlimited' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setMaxRepliesPerHour(opt.value)}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      maxRepliesPerHour === opt.value
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                Caps replies per hour for this Instagram account alone to prevent action blocks.
              </p>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="blocked-keywords-input"
                className="block font-display text-sm font-semibold text-slate-900"
              >
                Skip Spam / Blocked Words
              </label>
              <input
                id="blocked-keywords-input"
                type="text"
                value={blockedKeywordsInput}
                onChange={(e) => setBlockedKeywordsInput(e.target.value)}
                placeholder="e.g., promo, dm me, crypto, follow back"
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <p className="text-xs text-slate-500">
                Comma-separated words. Any comment containing these will be ignored for this account.
              </p>
            </div>
          </div>

          {isDirty && (
            <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
              <span className="text-xs text-slate-500">You have unsaved changes</span>
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                {savingSettings ? 'Saving…' : 'Save Settings'}
              </button>
            </div>
          )}
        </div>
      </form>

      {/* Recent Comment Activity Table */}
      <section className="bg-white border border-slate-200/90 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recent Comment Activity
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest comments and replies with each Reel’s upload time.
            </p>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('comments')}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap"
            >
              Comments
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('replies')}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap"
            >
              Replies
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {logs.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-900">No comment activity yet</p>
            <p className="text-xs text-slate-500">
              Once your selected Reel receives comments, replies will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">When</th>
                  <th className="py-3 px-5">Reel Uploaded</th>
                  <th className="py-3 px-5">Commenter</th>
                  <th className="py-3 px-5">Comment</th>
                  <th className="py-3 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {logs.slice(0, 8).map((log) => {
                  const matchedMedia = log.mediaId
                    ? mediaItems.find((m) => m.id === log.mediaId)
                    : undefined;
                  const reelLabel = matchedMedia?.caption || log.mediaCaption;
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3.5 px-5 text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatLogTime(log)}
                      </td>
                      <td className="py-3.5 px-5 text-xs whitespace-nowrap">
                        <p className="font-mono tabular-nums text-slate-700">
                          {formatMediaUploadTime(matchedMedia?.timestamp)}
                        </p>
                        {reelLabel ? (
                          <p className="text-[11px] text-slate-400 truncate max-w-[180px] mt-0.5">
                            {reelLabel}
                          </p>
                        ) : log.mediaId ? (
                          <p className="font-mono text-[10px] text-slate-400 mt-0.5">
                            ID: {log.mediaId.slice(-8)}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-3.5 px-5 text-xs font-medium text-slate-900 whitespace-nowrap">
                        @{log.commenterUsername}
                      </td>
                      <td className="py-3.5 px-5 text-xs text-slate-700 max-w-xs truncate">
                        {log.commentText}
                      </td>
                      <td className="py-3.5 px-5 whitespace-nowrap">
                        <StatusLabel status={log.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Collapsible Sample Comment Tester (tucked away until needed) */}
      <section className="bg-white border border-slate-200/90 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setTesterOpen((prev) => !prev)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50/70 transition-colors"
        >
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Test a Sample Comment
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Preview which rule would reply without posting anything to Instagram.
            </p>
          </div>
          {testerOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {testerOpen && (
          <div className="px-6 pb-6 pt-2 border-t border-slate-100 space-y-4">
            <form onSubmit={handleRunSimulator} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label htmlFor="sim-user" className="block text-xs font-medium text-slate-700 mb-1">
                  Username
                </label>
                <input
                  id="sim-user"
                  type="text"
                  value={simUser}
                  onChange={(e) => setSimUser(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="md:col-span-3">
                <label htmlFor="sim-media-select" className="block text-xs font-medium text-slate-700 mb-1">
                  Reel / Post
                </label>
                <select
                  id="sim-media-select"
                  value={simMediaId}
                  onChange={(e) => setSimMediaId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  <option value="">Any post</option>
                  {mediaItems.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.caption ? m.caption.slice(0, 42) : m.id}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-4">
                <label htmlFor="sim-comment" className="block text-xs font-medium text-slate-700 mb-1">
                  Sample comment
                </label>
                <input
                  id="sim-comment"
                  type="text"
                  value={simComment}
                  onChange={(e) => setSimComment(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="md:col-span-2">
                <button
                  type="submit"
                  disabled={simRunning || !simComment.trim()}
                  className="w-full px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {simRunning ? 'Testing…' : 'Test'}
                </button>
              </div>
            </form>

            {simError && (
              <p role="alert" className="text-xs text-red-700">
                {simError}
              </p>
            )}

            {simResult && (
              <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                <div className="flex items-center gap-3">
                  <StatusLabel status={simResult.decision.status} />
                  <span className="text-slate-500">{simResult.decision.reason}</span>
                </div>
                {simResult.decision.replyText && (
                  <p className="text-slate-900 font-medium">
                    Reply preview: “{simResult.decision.replyText}”
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
