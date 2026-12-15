import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { InstagramMediaItem, ReplyLogEntry } from '../types/automation';

interface RepliesViewProps {
  logs: ReplyLogEntry[];
  allLogs?: ReplyLogEntry[];
  activeAccountUsername?: string;
  connectedAccountCount?: number;
  mediaItems: InstagramMediaItem[];
  initialSearch?: string;
  onClearInitialSearch?: () => void;
  onSyncWebhooks: () => Promise<number | undefined>;
  onDeleteLog: (logId: string) => Promise<void>;
}

type ReplyFilter = 'all' | 'replied' | 'failed';

function formatSourceLabel(source: ReplyLogEntry['source']): string {
  if (source === 'manual') return 'Manual';
  if (source === 'simulator') return 'Test';
  return 'Live';
}

function formatReplyTime(entry: ReplyLogEntry): string {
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

function escapeCsvCell(value: string): string {
  const safe = value.replace(/"/g, '""');
  return `"${safe}"`;
}

export function RepliesView({
  logs,
  allLogs,
  activeAccountUsername,
  connectedAccountCount = 1,
  mediaItems,
  initialSearch = '',
  onClearInitialSearch,
  onSyncWebhooks,
  onDeleteLog,
}: RepliesViewProps) {
  const [accountScope, setAccountScope] = useState<'active' | 'all'>('active');
  const [filter, setFilter] = useState<ReplyFilter>('all');
  const [selectedMediaId, setSelectedMediaId] = useState<string>('all');
  const [search, setSearch] = useState(initialSearch);
  const [syncing, setSyncing] = useState(false);

  const showAccountToggle = connectedAccountCount > 1 && Array.isArray(allLogs);
  const activeLogs = showAccountToggle && accountScope === 'all' && allLogs ? allLogs : logs;

  useEffect(() => {
    if (initialSearch) {
      setSearch(initialSearch);
      onClearInitialSearch?.();
    }
  }, [initialSearch, onClearInitialSearch]);

  const mediaById = useMemo(
    () => new Map(mediaItems.map((m) => [m.id, m])),
    [mediaItems],
  );

  // Only include actual reply records (sent replies or failed reply attempts)
  const replyEntries = useMemo(
    () =>
      activeLogs.filter(
        (entry) =>
          entry.status === 'replied' ||
          entry.status === 'failed' ||
          Boolean(entry.replyText?.trim()),
      ),
    [activeLogs],
  );

  const stats = useMemo(() => {
    let sent = 0;
    let failed = 0;
    const ruleNames = new Set<string>();
    for (const entry of replyEntries) {
      if (entry.status === 'replied') {
        sent += 1;
        if (entry.matchedRuleName) ruleNames.add(entry.matchedRuleName);
      } else if (entry.status === 'failed') {
        failed += 1;
      }
    }
    const attempts = sent + failed;
    const successRate = attempts > 0 ? Math.round((sent / attempts) * 100) : null;
    return { total: replyEntries.length, sent, failed, successRate, rulesUsed: ruleNames.size };
  }, [replyEntries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return replyEntries.filter((entry) => {
      if (selectedMediaId !== 'all' && entry.mediaId !== selectedMediaId) return false;
      if (filter === 'replied' && entry.status !== 'replied') return false;
      if (filter === 'failed' && entry.status !== 'failed') return false;

      if (!q) return true;
      return (
        entry.commenterUsername.toLowerCase().includes(q) ||
        entry.replyText.toLowerCase().includes(q) ||
        entry.commentText.toLowerCase().includes(q) ||
        entry.matchedRuleName.toLowerCase().includes(q) ||
        entry.matchedKeyword.toLowerCase().includes(q) ||
        entry.mediaCaption.toLowerCase().includes(q)
      );
    });
  }, [replyEntries, filter, selectedMediaId, search]);

  const latestFailedWithReason = useMemo(
    () => replyEntries.find((entry) => entry.status === 'failed' && entry.errorMessage),
    [replyEntries],
  );

  const handleRefresh = async () => {
    setSyncing(true);
    try {
      await onSyncWebhooks();
    } finally {
      setSyncing(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Replied At',
      'Reel Uploaded',
      'Reel Caption',
      'Media ID',
      'Replied To',
      'Original Comment',
      'Reply Sent',
      'Rule',
      'Keyword',
      'Status',
      'Error',
    ];
    const rows = filtered.map((l) => {
      const media = l.mediaId ? mediaById.get(l.mediaId) : undefined;
      return [
        l.createdAt?.toDate ? l.createdAt.toDate().toISOString() : '',
        media?.timestamp || '',
        media?.caption || l.mediaCaption || '',
        l.mediaId,
        `@${l.commenterUsername}`,
        l.commentText,
        l.replyText,
        l.matchedRuleName,
        l.matchedKeyword,
        l.status === 'replied' ? 'Sent' : 'Failed',
        l.errorMessage,
      ];
    });
    const csv = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sheru-replies-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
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
            Each account tracks its own sent replies independently.
          </p>
        </div>
      )}

      {/* Flat 4-Column Summary Strip */}
      <section
        aria-label="Replies summary"
        className="bg-white border border-slate-200/90 rounded-2xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-100"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">Replies Sent</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-emerald-700 mt-1">
            {stats.sent}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Delivered to Instagram</p>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Failed</p>
          <p
            className={`font-mono tabular-nums text-2xl font-semibold mt-1 ${
              stats.failed > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {stats.failed}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Blocked or errored attempts</p>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Delivery Rate</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">
            {stats.successRate !== null ? `${stats.successRate}%` : '—'}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Successful out of all attempts</p>
        </div>

        <div className="p-5 border-l border-slate-100 lg:border-l-0">
          <p className="text-xs text-slate-500">Rules Triggered</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">
            {stats.rulesUsed}
          </p>
          <p className="text-xs text-slate-400 mt-0.5">Distinct reply rules used</p>
        </div>
      </section>

      {latestFailedWithReason && (
        <div className="bg-red-50/70 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-800 space-y-1">
          <p className="font-semibold text-red-900">
            Latest reply error on @{latestFailedWithReason.commenterUsername}
          </p>
          <p className="break-words leading-relaxed">{latestFailedWithReason.errorMessage}</p>
        </div>
      )}

      {/* Filter & Actions Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100/90 rounded-lg self-start">
          {(
            [
              { id: 'all', label: `All Replies (${stats.total})` },
              { id: 'replied', label: `Sent (${stats.sent})` },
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
              aria-label="Filter replies by Reel"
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

          <div className="relative flex-1 sm:w-56">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search reply, @user, rule…"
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

      {/* Replies Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden">
        {replyEntries.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-2">
            <h2 className="font-display text-base font-semibold text-slate-900">
              No replies sent yet
            </h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Every automatic reply sent to your Instagram followers will be tracked here with the
              reply text, matched rule, and Reel upload time.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500">
            No replies match your current search or filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-medium text-slate-500">
                  <th className="py-3 px-5">Replied</th>
                  <th className="py-3 px-4">Reel / Post &amp; Uploaded</th>
                  <th className="py-3 px-4">Replied To</th>
                  <th className="py-3 px-4">Reply Message</th>
                  <th className="py-3 px-4">Rule</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((entry) => {
                  const matchedMedia = entry.mediaId ? mediaById.get(entry.mediaId) : undefined;
                  const reelCaption = matchedMedia?.caption || entry.mediaCaption;
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/60 transition-colors align-top">
                      <td className="py-3.5 px-5 whitespace-nowrap">
                        <p className="font-mono tabular-nums text-slate-700">
                          {formatReplyTime(entry)}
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
                            <p className="text-[11px] text-slate-500 truncate max-w-[165px] mt-0.5">
                              {reelCaption ||
                                (entry.mediaId ? `ID ${entry.mediaId.slice(-8)}` : 'Unknown post')}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 max-w-[200px]">
                        <p className="font-medium text-slate-900">@{entry.commenterUsername}</p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          “{entry.commentText}”
                        </p>
                      </td>

                      <td className="py-3.5 px-4 max-w-xs space-y-1">
                        {entry.replyText ? (
                          <p className="text-slate-800 leading-relaxed break-words">
                            {entry.replyText}
                          </p>
                        ) : null}
                        {entry.status === 'failed' && entry.errorMessage ? (
                          <p className="text-red-700 font-medium leading-relaxed break-words">
                            {entry.errorMessage}
                          </p>
                        ) : null}
                      </td>

                      <td className="py-3.5 px-4 max-w-[170px]">
                        <p className="text-slate-800 font-medium truncate">
                          {entry.matchedRuleName || 'Default reply'}
                        </p>
                        {entry.matchedKeyword ? (
                          <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                            Keyword: “{entry.matchedKeyword}”
                          </p>
                        ) : null}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {entry.status === 'replied' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            Sent
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium text-red-700">
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            Failed
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => void onDeleteLog(entry.id)}
                          aria-label="Delete reply record"
                          className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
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
