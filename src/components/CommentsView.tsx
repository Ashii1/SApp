import { Fragment, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  Film,
  PauseCircle,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { InstagramMediaItem, ReplyLogEntry } from '../types/automation';

interface CommentsViewProps {
  logs: ReplyLogEntry[];
  allLogs?: ReplyLogEntry[];
  activeAccountUsername?: string;
  connectedAccountCount?: number;
  mediaItems: InstagramMediaItem[];
  metaConnected: boolean;
  automationEnabled?: boolean;
  scanningComments: boolean;
  onScanComments: () => Promise<void>;
  onSyncWebhooks: () => Promise<number | undefined>;
  onSendManualReply?: (entry: ReplyLogEntry, message: string) => Promise<boolean>;
  onDeleteLog: (logId: string) => Promise<void>;
  onViewInReplies: (query: string) => void;
}

type CommentFilter = 'all' | 'replied' | 'skipped' | 'duplicate' | 'failed';

function formatCommentTime(entry: ReplyLogEntry): string {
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

function formatSourceLabel(source: ReplyLogEntry['source']): string {
  if (source === 'manual') return 'Manual';
  if (source === 'simulator') return 'Test';
  return 'Live';
}

function escapeCsvCell(value: string): string {
  const safe = value.replace(/"/g, '""');
  return `"${safe}"`;
}

export function CommentsView({
  logs,
  allLogs,
  activeAccountUsername,
  connectedAccountCount = 1,
  mediaItems,
  metaConnected,
  automationEnabled = true,
  scanningComments,
  onScanComments,
  onSyncWebhooks,
  onSendManualReply,
  onDeleteLog,
  onViewInReplies,
}: CommentsViewProps) {
  const [accountScope, setAccountScope] = useState<'active' | 'all'>('active');
  const [filter, setFilter] = useState<CommentFilter>('all');
  const [selectedMediaId, setSelectedMediaId] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [syncing, setSyncing] = useState(false);

  // Inline one-click manual reply state
  const [replyingLogId, setReplyingLogId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [sendingManual, setSendingManual] = useState(false);

  const showAccountToggle = connectedAccountCount > 1 && Array.isArray(allLogs);
  const activeLogs = showAccountToggle && accountScope === 'all' && allLogs ? allLogs : logs;

  const mediaById = useMemo(
    () => new Map(mediaItems.map((m) => [m.id, m])),
    [mediaItems],
  );

  const stats = useMemo(() => {
    let replied = 0;
    let duplicates = 0;
    let skipped = 0;
    let failed = 0;
    for (const entry of activeLogs) {
      if (entry.status === 'replied') replied += 1;
      else if (entry.status === 'skipped_duplicate') duplicates += 1;
      else if (entry.status === 'failed') failed += 1;
      else skipped += 1;
    }
    return { total: activeLogs.length, replied, duplicates, skipped, failed };
  }, [activeLogs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeLogs.filter((entry) => {
      if (selectedMediaId !== 'all' && entry.mediaId !== selectedMediaId) return false;
      if (filter === 'replied' && entry.status !== 'replied') return false;
      if (filter === 'duplicate' && entry.status !== 'skipped_duplicate') return false;
      if (filter === 'failed' && entry.status !== 'failed') return false;
      if (
        filter === 'skipped' &&
        !['skipped_disabled', 'skipped_no_match', 'skipped_own'].includes(entry.status)
      ) {
        return false;
      }

      if (!q) return true;
      return (
        entry.commenterUsername.toLowerCase().includes(q) ||
        entry.commentText.toLowerCase().includes(q) ||
        entry.mediaCaption.toLowerCase().includes(q) ||
        entry.commentId.toLowerCase().includes(q) ||
        (entry.igUsername || '').toLowerCase().includes(q)
      );
    });
  }, [activeLogs, filter, selectedMediaId, search]);

  const handleRefresh = async () => {
    setSyncing(true);
    try {
      await onSyncWebhooks();
    } finally {
      setSyncing(false);
    }
  };

  const handleOpenManualReply = (entry: ReplyLogEntry) => {
    if (replyingLogId === entry.id) {
      setReplyingLogId(null);
      setReplyDraft('');
      return;
    }
    setReplyingLogId(entry.id);
    setReplyDraft(`@${entry.commenterUsername} `);
  };

  const handleSubmitManualReply = async (entry: ReplyLogEntry) => {
    if (!onSendManualReply || !replyDraft.trim()) return;
    setSendingManual(true);
    try {
      const ok = await onSendManualReply(entry, replyDraft);
      if (ok) {
        setReplyingLogId(null);
        setReplyDraft('');
      }
    } finally {
      setSendingManual(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Account',
      'Commented At',
      'Reel Uploaded',
      'Reel Caption',
      'Media ID',
      'Source',
      'Commenter',
      'Comment',
      'Status',
    ];
    const rows = filtered.map((l) => {
      const media = l.mediaId ? mediaById.get(l.mediaId) : undefined;
      return [
        l.igUsername ? `@${l.igUsername}` : activeAccountUsername ? `@${activeAccountUsername}` : '',
        l.createdAt?.toDate ? l.createdAt.toDate().toISOString() : '',
        media?.timestamp || '',
        media?.caption || l.mediaCaption || '',
        l.mediaId,
        formatSourceLabel(l.source),
        `@${l.commenterUsername}`,
        l.commentText,
        l.status,
      ];
    });
    const csv = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sheru-comments-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Multi-Account Scope Selector (only when 2+ accounts connected) */}
      {showAccountToggle && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 bg-slate-100/90 rounded-lg">
            <button
              type="button"
              onClick={() => setAccountScope('active')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                accountScope === 'active'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {activeAccountUsername ? `@${activeAccountUsername} only` : 'Active account'}
            </button>
            <button
              type="button"
              onClick={() => setAccountScope('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                accountScope === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Accounts ({connectedAccountCount})
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Comments and auto-replies are isolated per Instagram account.
          </p>
        </div>
      )}

      {/* Flat 4-Column Summary Strip */}
      <section
        aria-label="Comments summary"
        className="bg-white border border-slate-200/90 rounded-2xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-100"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">Total Comments</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">
            {stats.total}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">
            {accountScope === 'all' ? 'Across all accounts' : 'Recorded from Reels & tests'}
          </p>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Replied</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-emerald-700 mt-1">
            {stats.replied}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Auto &amp; manual replies delivered</p>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Already Replied</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">
            {stats.duplicates}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Skipped by duplicate protection</p>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Not Replied</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">
            {stats.skipped + stats.failed}
          </p>
          <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
            {stats.skipped} skipped · {stats.failed} failed
          </p>
        </div>
      </section>

      {/* Filter & Actions Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100/90 rounded-lg self-start">
          {(
            [
              { id: 'all', label: `All (${stats.total})` },
              { id: 'replied', label: `Replied (${stats.replied})` },
              { id: 'duplicate', label: `Already Replied (${stats.duplicates})` },
              { id: 'skipped', label: `Skipped (${stats.skipped})` },
              { id: 'failed', label: `Failed (${stats.failed})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mediaItems.length > 0 && accountScope === 'active' && (
            <select
              aria-label="Filter comments by Reel"
              value={selectedMediaId}
              onChange={(e) => setSelectedMediaId(e.target.value)}
              className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 focus:border-slate-900 focus:outline-none max-w-[200px]"
            >
              <option value="all">All Reels &amp; Posts</option>
              {mediaItems.map((m, idx) => (
                <option key={m.id} value={m.id}>
                  #{idx + 1} · {m.caption ? m.caption.slice(0, 32) : `Reel ${m.id.slice(-6)}`}
                </option>
              ))}
            </select>
          )}

          <div className="relative flex-1 sm:w-52">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user or comment…"
              className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Incoming Comments Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden">
        {activeLogs.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-3">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-slate-900">
                No comments recorded yet
              </h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                Incoming comments for {activeAccountUsername ? `@${activeAccountUsername}` : 'this account'} will appear here with the commenter, text, and Reel upload date.
              </p>
            </div>
            {metaConnected && (
              <button
                type="button"
                disabled={!automationEnabled || scanningComments}
                title={!automationEnabled ? 'Turn Auto-Reply On first to check comments' : 'Check for new comments now'}
                onClick={() => void onScanComments()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanningComments ? 'animate-spin' : ''}`} />
                {!automationEnabled
                  ? 'Turn Auto-Reply On to Check'
                  : scanningComments
                    ? 'Checking comments…'
                    : 'Check Comments Now'}
              </button>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500">
            No comments match your current search or filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-medium text-slate-500">
                  <th className="py-3 px-5">Commented</th>
                  <th className="py-3 px-4">Reel / Post &amp; Uploaded</th>
                  <th className="py-3 px-4">Commenter</th>
                  <th className="py-3 px-4">Comment</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((entry) => {
                  const matchedMedia = entry.mediaId ? mediaById.get(entry.mediaId) : undefined;
                  const reelCaption = matchedMedia?.caption || entry.mediaCaption;
                  const canManualReply =
                    Boolean(onSendManualReply) &&
                    metaConnected &&
                    accountScope === 'active' &&
                    /^[0-9]{1,64}$/.test(entry.commentId);
                  const isReplyingHere = replyingLogId === entry.id;

                  return (
                    <Fragment key={entry.id}>
                      <tr className="hover:bg-slate-50/60 transition-colors align-top">
                        <td className="py-3.5 px-5 whitespace-nowrap">
                          <p className="font-mono tabular-nums text-slate-700">
                            {formatCommentTime(entry)}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            {formatSourceLabel(entry.source)}
                            {accountScope === 'all' && entry.igUsername
                              ? ` · @${entry.igUsername}`
                              : ''}
                          </p>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex items-start gap-2.5">
                            {matchedMedia?.thumbnailUrl ? (
                              <img
                                src={matchedMedia.thumbnailUrl}
                                alt={reelCaption || 'Instagram Reel thumbnail'}
                                referrerPolicy="no-referrer"
                                className="w-9 h-9 rounded-md object-cover bg-slate-100 shrink-0"
                              />
                            ) : (
                              <div className="w-9 h-9 rounded-md bg-slate-100 text-slate-400 flex items-center justify-center shrink-0">
                                <Film className="w-4 h-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="font-mono tabular-nums text-slate-800">
                                {formatMediaUploadTime(matchedMedia?.timestamp)}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate max-w-[180px] mt-0.5">
                                {reelCaption ||
                                  (entry.mediaId ? `ID ${entry.mediaId.slice(-8)}` : 'Unknown post')}
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <p className="font-medium text-slate-900">@{entry.commenterUsername}</p>
                        </td>

                        <td className="py-3.5 px-4 max-w-md">
                          <p className="text-slate-700 leading-relaxed break-words">
                            {entry.commentText}
                          </p>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {entry.status === 'replied' ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              Replied
                            </span>
                          ) : entry.status === 'skipped_duplicate' ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-amber-700">
                              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                              Already replied
                            </span>
                          ) : entry.status === 'failed' ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-red-700">
                              <XCircle className="w-3.5 h-3.5 shrink-0" />
                              Failed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 font-medium text-slate-500">
                              <PauseCircle className="w-3.5 h-3.5 shrink-0" />
                              {entry.status === 'skipped_disabled'
                                ? 'Paused'
                                : entry.status === 'skipped_own'
                                  ? 'Own comment'
                                  : 'Skipped'}
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {canManualReply && entry.status !== 'replied' && (
                              <button
                                type="button"
                                onClick={() => handleOpenManualReply(entry)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 transition-colors"
                              >
                                <Reply className="w-3.5 h-3.5" />
                                {isReplyingHere ? 'Cancel' : 'Quick Reply'}
                              </button>
                            )}
                            {(entry.status === 'replied' || entry.status === 'failed') && (
                              <button
                                type="button"
                                onClick={() => onViewInReplies(entry.commenterUsername)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-950 transition-colors"
                              >
                                View
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void onDeleteLog(entry.id)}
                              aria-label="Delete comment record"
                              className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isReplyingHere && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={6} className="px-5 py-3">
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSubmitManualReply(entry);
                              }}
                              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                            >
                              <input
                                type="text"
                                value={replyDraft}
                                onChange={(e) => setReplyDraft(e.target.value)}
                                placeholder={`Reply to @${entry.commenterUsername} on Instagram…`}
                                maxLength={1000}
                                className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                              />
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="submit"
                                  disabled={sendingManual || !replyDraft.trim()}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-40 transition-colors whitespace-nowrap"
                                >
                                  <Send className="w-3.5 h-3.5" />
                                  {sendingManual ? 'Sending…' : 'Send Reply'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyingLogId(null);
                                    setReplyDraft('');
                                  }}
                                  aria-label="Close manual reply"
                                  className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </form>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
