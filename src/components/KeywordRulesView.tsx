import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { AutomationRule } from '../types/automation';

interface KeywordRulesViewProps {
  rules: AutomationRule[];
  onCreateNew: () => void;
  onEdit: (rule: AutomationRule) => void;
  onToggle: (rule: AutomationRule) => Promise<void>;
  onDelete: (rule: AutomationRule) => Promise<void>;
  onLoadStarters: () => Promise<void>;
}

type RuleFilter = 'all' | 'media' | 'global' | 'enabled' | 'paused';

function formatMediaTypeLabel(type: AutomationRule['mediaType']): string {
  if (type === 'REELS') return 'Reel';
  if (type === 'IMAGE') return 'Photo';
  if (type === 'VIDEO') return 'Video';
  if (type === 'CAROUSEL_ALBUM') return 'Carousel';
  return 'All posts';
}

export function KeywordRulesView({
  rules,
  onCreateNew,
  onEdit,
  onToggle,
  onDelete,
  onLoadStarters,
}: KeywordRulesViewProps) {
  const [filter, setFilter] = useState<RuleFilter>('all');
  const [search, setSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [loadingStarters, setLoadingStarters] = useState(false);

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rules.filter((r) => {
      if (filter === 'global' && r.scope !== 'global') return false;
      if (filter === 'media' && r.scope !== 'media') return false;
      if (filter === 'enabled' && !r.enabled) return false;
      if (filter === 'paused' && r.enabled) return false;

      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.replyText.toLowerCase().includes(q) ||
        r.keywords.some((kw) => kw.toLowerCase().includes(q)) ||
        r.mediaCaption.toLowerCase().includes(q) ||
        r.mediaId.toLowerCase().includes(q)
      );
    });
  }, [rules, filter, search]);

  const handleLoadStarters = async () => {
    setLoadingStarters(true);
    try {
      await onLoadStarters();
    } finally {
      setLoadingStarters(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100/90 rounded-lg self-start">
          {(
            [
              { id: 'all', label: `All (${rules.length})` },
              { id: 'media', label: 'Selected Reels' },
              { id: 'global', label: 'All Posts' },
              { id: 'enabled', label: 'Active' },
              { id: 'paused', label: 'Paused' },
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

        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 md:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rules or keywords…"
              className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={onCreateNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Rule
          </button>
        </div>
      </div>

      {/* Rules Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden">
        {rules.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-4">
            <div className="space-y-1.5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                No reply rules yet
              </h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                Create a rule to send custom replies for keywords like “price”, “link”, or “collab”,
                or reply to every comment on a specific Reel.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onCreateNew}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Create First Rule
              </button>
              <button
                type="button"
                disabled={loadingStarters}
                onClick={handleLoadStarters}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                {loadingStarters ? 'Adding examples…' : 'Add 3 Example Rules'}
              </button>
            </div>
          </div>
        ) : filteredRules.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500">
            No rules match your search or filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-medium text-slate-500">
                  <th className="py-3 px-5">Rule</th>
                  <th className="py-3 px-4">Trigger</th>
                  <th className="py-3 px-4">Reply Message</th>
                  <th className="py-3 px-4 text-right">Replies</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredRules.map((rule) => (
                  <tr key={rule.id} className="hover:bg-slate-50/60 transition-colors align-top">
                    <td className="py-4 px-5 max-w-[240px]">
                      <p className="font-medium text-slate-900 truncate">{rule.name}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {rule.scope === 'media'
                          ? `${formatMediaTypeLabel(rule.mediaType)} · ${rule.mediaCaption || `ID ${rule.mediaId.slice(-6)}`}`
                          : `All posts · ${formatMediaTypeLabel(rule.mediaType)}`}
                      </p>
                    </td>
                    <td className="py-4 px-4 max-w-[200px]">
                      {rule.triggerType === 'all_comments' ? (
                        <span className="font-medium text-slate-800">Every comment</span>
                      ) : (
                        <div>
                          <p className="text-slate-800 break-words leading-relaxed">
                            {rule.keywords.join(', ')}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5 capitalize">
                            {rule.matchType.replace('_', ' ')}
                          </p>
                        </div>
                      )}
                    </td>
                    <td className="py-4 px-4 max-w-xs">
                      <p className="text-slate-700 leading-relaxed line-clamp-2">{rule.replyText}</p>
                    </td>
                    <td className="py-4 px-4 text-right font-mono tabular-nums text-slate-600">
                      {rule.hitCount}
                    </td>
                    <td className="py-4 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void onToggle(rule)}
                        className={`text-xs font-medium underline-offset-2 hover:underline ${
                          rule.enabled ? 'text-emerald-700' : 'text-slate-400 hover:text-slate-700'
                        }`}
                      >
                        {rule.enabled ? 'Active' : 'Paused'}
                      </button>
                    </td>
                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onEdit(rule)}
                          aria-label={`Edit ${rule.name}`}
                          className="p-1.5 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteId === rule.id ? (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDelete(rule);
                            }}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors"
                          >
                            Delete
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(rule.id)}
                            aria-label={`Delete ${rule.name}`}
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
