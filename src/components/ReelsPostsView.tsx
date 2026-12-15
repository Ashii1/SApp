import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Film,
  Image as ImageIcon,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { postBatchCommentsOnMedia, type BatchCommentResult } from '../lib/api';
import type { AutomationRule, InstagramMediaItem, MetaAuthStatus } from '../types/automation';

const SAVED_COMMENTS_KEY = 'sheru_quick_two_comments_v1';

interface ReelsPostsViewProps {
  metaStatus: MetaAuthStatus | null;
  mediaItems: InstagramMediaItem[];
  mediaLoading: boolean;
  mediaError: string | null;
  rules: AutomationRule[];
  automationEnabled?: boolean;
  scanningComments: boolean;
  onScanMediaComments: (mediaId: string) => Promise<void>;
  onScanAllSelected: () => Promise<void>;
  onSelectOnlyMedia: (media: InstagramMediaItem) => Promise<boolean>;
  onAddMediaToAutoReply: (media: InstagramMediaItem) => Promise<boolean>;
  onUnlockAllMedia: () => Promise<void>;
  onRefreshMedia: () => Promise<void>;
  onCreateRuleForMedia: (media?: InstagramMediaItem) => void;
  onEditRule: (rule: AutomationRule) => void;
  onToggleRule: (rule: AutomationRule) => Promise<void>;
  onGoToSetup: () => void;
}

function formatUploadDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function MediaThumb({ item }: { item: InstagramMediaItem }) {
  const [failed, setFailed] = useState(false);

  if (!item.thumbnailUrl || failed) {
    return (
      <div className="w-full h-full bg-slate-100 flex flex-col items-center justify-center text-slate-400 gap-1.5">
        {item.mediaType === 'REELS' || item.mediaType === 'VIDEO' ? (
          <Film className="w-5 h-5" />
        ) : (
          <ImageIcon className="w-5 h-5" />
        )}
        <span className="text-[11px] font-mono">{item.mediaType}</span>
      </div>
    );
  }

  return (
    <img
      src={item.thumbnailUrl}
      alt={item.caption ? item.caption.slice(0, 80) : `Instagram ${item.mediaType}`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover"
    />
  );
}

export function ReelsPostsView({
  metaStatus,
  mediaItems,
  mediaLoading,
  mediaError,
  rules,
  automationEnabled = true,
  scanningComments,
  onScanMediaComments,
  onScanAllSelected,
  onSelectOnlyMedia,
  onAddMediaToAutoReply,
  onUnlockAllMedia,
  onRefreshMedia,
  onCreateRuleForMedia,
  onEditRule,
  onToggleRule,
  onGoToSetup,
}: ReelsPostsViewProps) {
  const mediaScopedRules = rules.filter((r) => r.scope === 'media');
  const activeMediaRules = mediaScopedRules.filter((r) => r.enabled && r.mediaId.trim().length > 0);
  const lockedToSelectedMediaOnly = activeMediaRules.length > 0;
  const [lockingMediaId, setLockingMediaId] = useState<string | null>(null);
  const [gridFilter, setGridFilter] = useState<'all' | 'active'>('all');

  // Optional Manual 2-Comments Drawer (closed by default to keep UI clean)
  const [showManualPoster, setShowManualPoster] = useState(false);
  const [selectedMediaId, setSelectedMediaId] = useState<string>('');
  const [commentOne, setCommentOne] = useState<string>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(SAVED_COMMENTS_KEY) || '{}') as {
        c1?: string;
      };
      return parsed.c1 || '';
    } catch {
      return '';
    }
  });
  const [commentTwo, setCommentTwo] = useState<string>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(SAVED_COMMENTS_KEY) || '{}') as {
        c2?: string;
      };
      return parsed.c2 || '';
    } catch {
      return '';
    }
  });
  const [commentDelaySeconds, setCommentDelaySeconds] = useState<number>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(SAVED_COMMENTS_KEY) || '{}') as {
        delay?: number;
      };
      return typeof parsed.delay === 'number' && parsed.delay >= 0 && parsed.delay <= 60
        ? parsed.delay
        : 8;
    } catch {
      return 8;
    }
  });
  const [postingComments, setPostingComments] = useState(false);
  const [postResult, setPostResult] = useState<BatchCommentResult | null>(null);
  const [postError, setPostError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedMediaId && mediaItems.length > 0) {
      setSelectedMediaId(mediaItems[0].id);
    }
  }, [mediaItems, selectedMediaId]);

  const persistCommentDrafts = (c1: string, c2: string, delay = commentDelaySeconds) => {
    try {
      window.localStorage.setItem(SAVED_COMMENTS_KEY, JSON.stringify({ c1, c2, delay }));
    } catch {
      // Ignore storage errors
    }
  };

  const handleOpenManualPosterFor = (item: InstagramMediaItem) => {
    setSelectedMediaId(item.id);
    setPostResult(null);
    setPostError(null);
    setShowManualPoster(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePostTwoComments = async () => {
    const targetId = selectedMediaId.trim();
    const c1 = commentOne.trim();
    const c2 = commentTwo.trim();
    if (!targetId) {
      setPostError('Select a post first.');
      return;
    }
    if (!c1 || !c2) {
      setPostError('Write both Comment 1 and Comment 2 before posting.');
      return;
    }

    setPostingComments(true);
    setPostError(null);
    setPostResult(null);
    try {
      const result = await postBatchCommentsOnMedia(targetId, [c1, c2], commentDelaySeconds);
      setPostResult(result);
      void onRefreshMedia();
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Unable to post comments to Instagram.');
    } finally {
      setPostingComments(false);
    }
  };

  const activeMediaIdSet = new Set(activeMediaRules.map((r) => r.mediaId.trim()));
  const visibleMediaItems =
    gridFilter === 'active'
      ? mediaItems.filter((item) => activeMediaIdSet.has(item.id))
      : mediaItems;

  return (
    <div className="space-y-6">
      {/* Clean Single-Row Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setGridFilter('all')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              gridFilter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Posts ({mediaItems.length})
          </button>
          <button
            type="button"
            onClick={() => setGridFilter('active')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              gridFilter === 'active'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Auto-Reply On ({activeMediaIdSet.size})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {lockedToSelectedMediaOnly && (
            <button
              type="button"
              disabled={!automationEnabled || scanningComments}
              title={!automationEnabled ? 'Turn Auto-Reply On first to check comments' : 'Check selected Reels for new comments'}
              onClick={() => void onScanAllSelected()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanningComments ? 'animate-spin' : ''}`} />
              {scanningComments
                ? 'Checking…'
                : `Check Selected (${activeMediaIdSet.size})`}
            </button>
          )}
          {metaStatus?.connected && (
            <>
              <button
                type="button"
                onClick={() => setShowManualPoster((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                  showManualPoster
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                Post 2 Comments
              </button>
              <button
                type="button"
                onClick={() => void onRefreshMedia()}
                disabled={mediaLoading}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${mediaLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </>
          )}
        </div>
      </div>

      {/* Quiet Selection Summary Bar */}
      {lockedToSelectedMediaOnly && (
        <div className="bg-white border border-slate-200/90 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>
              <strong className="font-semibold text-slate-900">
                {automationEnabled
                  ? `Replying on ${activeMediaIdSet.size} selected Reel${activeMediaIdSet.size === 1 ? '' : 's'} only`
                  : `${activeMediaIdSet.size} Reel${activeMediaIdSet.size === 1 ? '' : 's'} selected (Auto-Reply Off)`}
              </strong>
              {' · '}
              {automationEnabled
                ? 'All other posts are automatically skipped.'
                : 'No comments are being fetched until you turn Auto-Reply On.'}
            </span>
          </div>
          <button
            type="button"
            disabled={lockingMediaId !== null}
            onClick={async () => {
              setLockingMediaId('all');
              try {
                await onUnlockAllMedia();
              } finally {
                setLockingMediaId(null);
              }
            }}
            className="text-xs font-medium text-slate-600 hover:text-slate-950 underline underline-offset-2 whitespace-nowrap"
          >
            Turn off all selected Reels
          </button>
        </div>
      )}

      {/* Optional Collapsible Manual 2-Comments Tool */}
      {metaStatus?.connected && showManualPoster && (
        <section className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Post 2 Manual Comments
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Publish two comments from your account on one post (separate from auto-reply).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowManualPoster(false)}
              aria-label="Close manual comment poster"
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-4">
            <div>
              <label htmlFor="quick-comment-post-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                Choose Post
              </label>
              <select
                id="quick-comment-post-select"
                value={selectedMediaId}
                onChange={(e) => {
                  setSelectedMediaId(e.target.value);
                  setPostResult(null);
                  setPostError(null);
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                {mediaItems.map((item, idx) => (
                  <option key={item.id} value={item.id}>
                    #{idx + 1} · {item.caption ? item.caption.slice(0, 68) : `Post ${item.id.slice(-6)}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="quick-comment-1" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Comment 1
                </label>
                <textarea
                  id="quick-comment-1"
                  rows={2}
                  value={commentOne}
                  onChange={(e) => {
                    setCommentOne(e.target.value);
                    persistCommentDrafts(e.target.value, commentTwo);
                  }}
                  placeholder="First comment…"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="quick-comment-2" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Comment 2
                </label>
                <textarea
                  id="quick-comment-2"
                  rows={2}
                  value={commentTwo}
                  onChange={(e) => {
                    setCommentTwo(e.target.value);
                    persistCommentDrafts(commentOne, e.target.value);
                  }}
                  placeholder="Second comment…"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <span>Gap:</span>
                {[0, 5, 8, 15].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => {
                      setCommentDelaySeconds(sec);
                      persistCommentDrafts(commentOne, commentTwo, sec);
                    }}
                    className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors ${
                      commentDelaySeconds === sec
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handlePostTwoComments()}
                disabled={postingComments || !selectedMediaId.trim() || !commentOne.trim() || !commentTwo.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {postingComments ? 'Posting…' : 'Post Both Comments'}
              </button>
            </div>

            {postError && (
              <p role="alert" className="text-xs text-red-700">
                {postError}
              </p>
            )}

            {postResult && (
              <div className="pt-2 border-t border-slate-100 space-y-1 text-xs">
                {postResult.posted.map((entry) => (
                  <p key={entry.index} className="text-emerald-700">
                    Comment {entry.index} posted: “{entry.message.slice(0, 70)}”
                  </p>
                ))}
                {postResult.failed.map((entry) => (
                  <p key={entry.index} className="text-red-700">
                    Comment {entry.index} failed: {entry.error}
                  </p>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Main Reels & Posts Grid */}
      {!metaStatus?.connected ? (
        <div className="bg-white border border-slate-200/90 rounded-xl p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="space-y-1 max-w-lg">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Connect your Instagram account
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Once connected, all of your Reels and posts will appear here so you can turn on
              auto-replies with a single click.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToSetup}
            className="px-4 py-2.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap self-start sm:self-center"
          >
            Connect Instagram
          </button>
        </div>
      ) : mediaError ? (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-5 text-xs text-red-700">
          {mediaError}
        </div>
      ) : mediaLoading && mediaItems.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="bg-white border border-slate-200 rounded-xl p-4 animate-pulse space-y-3">
              <div className="aspect-[4/3] bg-slate-100 rounded-lg" />
              <div className="h-3.5 bg-slate-100 rounded w-3/4" />
              <div className="h-8 bg-slate-100 rounded w-full" />
            </div>
          ))}
        </div>
      ) : visibleMediaItems.length === 0 ? (
        <div className="bg-white border border-slate-200/90 rounded-xl p-10 text-center space-y-2">
          <p className="text-sm font-medium text-slate-900">
            {gridFilter === 'active' ? 'No Reels selected yet' : 'No posts found'}
          </p>
          <p className="text-xs text-slate-500">
            {gridFilter === 'active'
              ? 'Switch to All Posts and click "Turn On Auto-Reply" on any Reel.'
              : 'Publish a Reel or post on Instagram, then click Refresh.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {visibleMediaItems.map((item) => {
            const attachedRules = mediaScopedRules.filter((r) => r.mediaId === item.id);
            const activeRule = attachedRules.find((r) => r.enabled) || null;
            const uploadDate = formatUploadDate(item.timestamp);

            return (
              <article
                key={item.id}
                className={`bg-white border rounded-xl overflow-hidden flex flex-col justify-between transition-colors ${
                  activeRule ? 'border-emerald-600' : 'border-slate-200/90'
                }`}
              >
                <div>
                  <div className="aspect-[4/3] w-full bg-slate-100 overflow-hidden border-b border-slate-100">
                    <MediaThumb item={item} />
                  </div>

                  <div className="p-4 space-y-2.5">
                    {/* Clean unboxed metadata row */}
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="truncate">
                        {item.mediaType === 'REELS' ? 'Reel' : 'Post'}
                        {uploadDate ? ` · ${uploadDate}` : ''}
                        {' · '}
                        <span className="font-mono tabular-nums">{item.commentsCount}</span> comments
                      </span>
                      {item.permalink && (
                        <a
                          href={item.permalink}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="View on Instagram"
                          className="text-slate-400 hover:text-slate-900 shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>

                    <p className="text-sm text-slate-900 font-medium leading-snug line-clamp-2 min-h-[2.5rem]">
                      {item.caption || `Instagram ${item.mediaType === 'REELS' ? 'Reel' : 'Post'}`}
                    </p>

                    {activeRule ? (
                      <div className="pt-2 border-t border-slate-100 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            Auto-Reply Active
                          </span>
                          <button
                            type="button"
                            onClick={() => void onToggleRule(activeRule)}
                            className="text-slate-500 hover:text-amber-700 font-medium"
                          >
                            Turn Off
                          </button>
                        </div>
                        <p className="text-xs text-slate-500 truncate">
                          “{activeRule.replyText}”
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Single clean action row (no 3-button stack!) */}
                <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2">
                  {activeRule ? (
                    <>
                      <button
                        type="button"
                        disabled={!automationEnabled || scanningComments}
                        title={!automationEnabled ? 'Turn Auto-Reply On first to check comments' : 'Check comments on this Reel now'}
                        onClick={() => void onScanMediaComments(item.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${scanningComments ? 'animate-spin' : ''}`} />
                        {scanningComments ? 'Checking…' : 'Check Now'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditRule(activeRule)}
                        aria-label="Edit reply message"
                        title="Edit reply message"
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={lockingMediaId !== null}
                        onClick={async () => {
                          setLockingMediaId(item.id);
                          try {
                            if (lockedToSelectedMediaOnly) {
                              await onAddMediaToAutoReply(item);
                            } else {
                              await onSelectOnlyMedia(item);
                            }
                          } finally {
                            setLockingMediaId(null);
                          }
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        {lockingMediaId === item.id
                          ? 'Turning On…'
                          : 'Turn On Auto-Reply'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onCreateRuleForMedia(item)}
                        aria-label="Custom rule for this post"
                        title="Custom keyword or reply rule"
                        className="p-2 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors shrink-0"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleOpenManualPosterFor(item)}
                    aria-label="Post 2 manual comments on this post"
                    title="Post 2 manual comments"
                    className="p-2 text-slate-500 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors shrink-0"
                  >
                    <MessageSquarePlus className="w-4 h-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
