import { useEffect, useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import {
  SCHEMA_LIMITS,
  type AutomationRule,
  type InstagramMediaItem,
  type KeywordMatchType,
  type RuleMediaType,
  type RuleScope,
  type TriggerType,
} from '../types/automation';
import type { RuleDraftInput } from '../lib/validation';

interface RuleEditorModalProps {
  open: boolean;
  editingRule: AutomationRule | null;
  presetMedia?: InstagramMediaItem | null;
  defaultReplyTemplate?: string;
  mediaItems: InstagramMediaItem[];
  onClose: () => void;
  onSave: (draft: RuleDraftInput, editingId?: string) => Promise<boolean>;
}

export function RuleEditorModal({
  open,
  editingRule,
  presetMedia,
  defaultReplyTemplate,
  mediaItems,
  onClose,
  onSave,
}: RuleEditorModalProps) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<RuleScope>('global');
  const [mediaId, setMediaId] = useState('');
  const [mediaCaption, setMediaCaption] = useState('');
  const [mediaType, setMediaType] = useState<RuleMediaType>('ALL');
  const [mediaThumbnailUrl, setMediaThumbnailUrl] = useState('');
  const [triggerType, setTriggerType] = useState<TriggerType>('keywords');
  const [matchType, setMatchType] = useState<KeywordMatchType>('contains');
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState('');
  const [replyText, setReplyText] = useState('');
  const [priority, setPriority] = useState(10);
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setKeywordInput('');

    if (editingRule) {
      setName(editingRule.name);
      setScope(editingRule.scope);
      setMediaId(editingRule.mediaId);
      setMediaCaption(editingRule.mediaCaption);
      setMediaType(editingRule.mediaType);
      setMediaThumbnailUrl(editingRule.mediaThumbnailUrl);
      setTriggerType(editingRule.triggerType);
      setMatchType(editingRule.matchType);
      setKeywords(editingRule.keywords);
      setReplyText(editingRule.replyText);
      setPriority(editingRule.priority);
      setEnabled(editingRule.enabled);
    } else if (presetMedia) {
      const shortCaption = presetMedia.caption
        ? presetMedia.caption.slice(0, 42) + (presetMedia.caption.length > 42 ? '…' : '')
        : `${presetMedia.mediaType} ${presetMedia.id.slice(-6)}`;
      setName(`Post Rule — ${shortCaption}`);
      setScope('media');
      setMediaId(presetMedia.id);
      setMediaCaption(presetMedia.caption.slice(0, 300));
      setMediaType(presetMedia.mediaType);
      setMediaThumbnailUrl(presetMedia.thumbnailUrl);
      setTriggerType('all_comments');
      setMatchType('contains');
      setKeywords([]);
      setReplyText(
        defaultReplyTemplate?.trim() || 'Hey {username}, thanks for commenting on this post!',
      );
      setPriority(1);
      setEnabled(true);
    } else {
      setName('');
      setScope('global');
      setMediaId('');
      setMediaCaption('');
      setMediaType('ALL');
      setMediaThumbnailUrl('');
      setTriggerType('keywords');
      setMatchType('contains');
      setKeywords([]);
      setReplyText('Hey {username}, thanks for reaching out! Check our bio link for details.');
      setPriority(10);
      setEnabled(true);
    }
  }, [open, editingRule, presetMedia, defaultReplyTemplate]);

  if (!open) return null;

  const addKeywordTokens = (raw: string) => {
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    setKeywords((prev) => {
      const next = [...prev];
      const existingLower = new Set(prev.map((k) => k.toLowerCase()));
      for (const token of parts) {
        if (next.length >= SCHEMA_LIMITS.KEYWORDS_MAX_COUNT) break;
        const trimmed = token.slice(0, SCHEMA_LIMITS.KEYWORD_MAX_LENGTH);
        if (!existingLower.has(trimmed.toLowerCase())) {
          existingLower.add(trimmed.toLowerCase());
          next.push(trimmed);
        }
      }
      return next;
    });
    setKeywordInput('');
  };

  const handleKeywordKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addKeywordTokens(keywordInput);
    }
  };

  const handleSelectMediaItem = (selectedId: string) => {
    setMediaId(selectedId);
    const found = mediaItems.find((m) => m.id === selectedId);
    if (found) {
      setMediaCaption(found.caption.slice(0, 300));
      setMediaType(found.mediaType);
      setMediaThumbnailUrl(found.thumbnailUrl);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const finalKeywords = keywordInput.trim()
      ? [
          ...keywords,
          ...keywordInput
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ]
      : keywords;

    if (!name.trim()) {
      setError('Give this rule a clear name.');
      return;
    }
    if (scope === 'media' && !mediaId.trim()) {
      setError('Select a Reel or post, or enter an Instagram Media ID.');
      return;
    }
    if (triggerType === 'keywords' && finalKeywords.length === 0) {
      setError('Add at least one keyword, or switch trigger to Every comment.');
      return;
    }
    if (!replyText.trim()) {
      setError('Write the automated reply message.');
      return;
    }

    setSaving(true);
    try {
      const ok = await onSave(
        {
          name,
          scope,
          mediaId: scope === 'media' ? mediaId : '',
          mediaCaption: scope === 'media' ? mediaCaption : '',
          mediaType,
          mediaThumbnailUrl: scope === 'media' ? mediaThumbnailUrl : '',
          triggerType,
          matchType,
          keywords: triggerType === 'keywords' ? finalKeywords : [],
          replyText,
          priority,
          enabled,
        },
        editingRule?.id,
      );
      if (ok) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const replyVariations = replyText
    .split(/\r?\n---\r?\n|\s*\|\s*/)
    .map((v) => v.trim())
    .filter(Boolean);
  const previewRendered = (replyVariations[0] || replyText)
    .replace(/\{username\}/gi, '@rohan_creates')
    .replace(/\{handle\}/gi, 'rohan_creates');

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rule-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full my-8 overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="rule-modal-title" className="font-display text-base font-semibold text-slate-900">
              {editingRule ? 'Edit Automation Rule' : 'Create Automation Rule'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Per-Reel/post rules are always evaluated before global rules.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
              {error}
            </div>
          )}

          {/* Rule Name & Priority */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
            <div className="sm:col-span-9">
              <label htmlFor="rule-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                Rule name
              </label>
              <input
                id="rule-name"
                type="text"
                maxLength={SCHEMA_LIMITS.RULE_NAME_MAX}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Price inquiry reply or Launch Reel link drop"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="rule-priority" className="block text-xs font-medium text-slate-700 mb-1.5">
                Priority (1–100)
              </label>
              <input
                id="rule-priority"
                type="number"
                min={1}
                max={100}
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Scope selector */}
          <div className="space-y-3">
            <span className="block text-xs font-medium text-slate-700">Where should this rule run?</span>
            <div className="inline-flex p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setScope('global');
                  setMediaType('ALL');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  scope === 'global'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All Reels &amp; Posts
              </button>
              <button
                type="button"
                onClick={() => setScope('media')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  scope === 'media'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Specific Reel or Post
              </button>
            </div>

            {scope === 'global' ? (
              <div>
                <label htmlFor="global-media-type" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Content type filter
                </label>
                <select
                  id="global-media-type"
                  value={mediaType}
                  onChange={(e) => setMediaType(e.target.value as RuleMediaType)}
                  className="w-full sm:w-64 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  <option value="ALL">All content (Reels, Posts, Carousels)</option>
                  <option value="REELS">Reels only</option>
                  <option value="IMAGE">Image posts only</option>
                  <option value="CAROUSEL_ALBUM">Carousel posts only</option>
                  <option value="VIDEO">Videos only</option>
                </select>
              </div>
            ) : (
              <div className="space-y-3 bg-slate-50 border border-slate-200 rounded-lg p-4">
                {mediaItems.length > 0 && (
                  <div>
                    <label htmlFor="media-picker" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Pick from your Instagram Reels &amp; Posts
                    </label>
                    <select
                      id="media-picker"
                      value={mediaItems.some((m) => m.id === mediaId) ? mediaId : ''}
                      onChange={(e) => handleSelectMediaItem(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      <option value="">Select a connected Reel or post…</option>
                      {mediaItems.map((item) => (
                        <option key={item.id} value={item.id}>
                          [{item.mediaType}] {item.caption ? item.caption.slice(0, 68) : item.id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="media-id-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Instagram Media ID
                    </label>
                    <input
                      id="media-id-input"
                      type="text"
                      value={mediaId}
                      onChange={(e) => setMediaId(e.target.value)}
                      placeholder="e.g., 17984512304981234"
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="media-type-specific" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Format
                    </label>
                    <select
                      id="media-type-specific"
                      value={mediaType === 'ALL' ? 'REELS' : mediaType}
                      onChange={(e) => setMediaType(e.target.value as RuleMediaType)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      <option value="REELS">Reel</option>
                      <option value="IMAGE">Image Post</option>
                      <option value="CAROUSEL_ALBUM">Carousel</option>
                      <option value="VIDEO">Video</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="media-caption-note" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Post caption / label (for your reference)
                  </label>
                  <input
                    id="media-caption-note"
                    type="text"
                    maxLength={SCHEMA_LIMITS.MEDIA_CAPTION_MAX}
                    value={mediaCaption}
                    onChange={(e) => setMediaCaption(e.target.value)}
                    placeholder="e.g., Weekend Sheru City Street Food Reel"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Trigger Type */}
          <div className="space-y-3">
            <span className="block text-xs font-medium text-slate-700">Trigger condition</span>
            <div className="inline-flex p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setTriggerType('keywords')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  triggerType === 'keywords'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Selected Keywords
              </button>
              <button
                type="button"
                onClick={() => setTriggerType('all_comments')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  triggerType === 'all_comments'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Every Comment
              </button>
            </div>

            {triggerType === 'keywords' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-8">
                    <label htmlFor="keyword-entry" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Keywords (press Enter or comma to add, max {SCHEMA_LIMITS.KEYWORDS_MAX_COUNT})
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="keyword-entry"
                        type="text"
                        value={keywordInput}
                        onChange={(e) => setKeywordInput(e.target.value)}
                        onKeyDown={handleKeywordKeyDown}
                        placeholder="price, link, dm, details"
                        className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => addKeywordTokens(keywordInput)}
                        className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>
                  </div>
                  <div className="sm:col-span-4">
                    <label htmlFor="match-type" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Matching mode
                    </label>
                    <select
                      id="match-type"
                      value={matchType}
                      onChange={(e) => setMatchType(e.target.value as KeywordMatchType)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      <option value="contains">Contains keyword</option>
                      <option value="exact">Exact match</option>
                      <option value="starts_with">Starts with keyword</option>
                    </select>
                  </div>
                </div>

                {keywords.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {keywords.map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        onClick={() => setKeywords((prev) => prev.filter((item) => item !== kw))}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono text-slate-800 bg-slate-100 border border-slate-200 rounded-md hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors"
                        title="Click to remove keyword"
                      >
                        {kw}
                        <X className="w-3 h-3" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Reply Template */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="reply-text" className="text-xs font-medium text-slate-700">
                Automated reply message
              </label>
              <button
                type="button"
                onClick={() => setReplyText((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}{username}`)}
                className="text-xs font-mono text-slate-600 hover:text-slate-900 underline underline-offset-2"
              >
                Insert {'{username}'}
              </button>
            </div>
            <textarea
              id="reply-text"
              rows={3}
              maxLength={SCHEMA_LIMITS.REPLY_TEXT_MAX}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="Thanks {username}! Check your DMs for the link."
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none resize-y"
            />
            <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                Use <span className="font-mono text-slate-700">{'{username}'}</span> to mention the commenter. Separate reply variations with <span className="font-mono text-slate-700">|</span>.
              </span>
              <span className="font-mono tabular-nums shrink-0">
                {replyText.length} / {SCHEMA_LIMITS.REPLY_TEXT_MAX}
              </span>
            </div>

            {replyText.trim() && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs text-slate-700">
                <span className="font-medium text-slate-500 block mb-1">
                  {replyVariations.length > 1
                    ? `Rendered preview (1 of ${replyVariations.length} rotating variations)`
                    : 'Rendered preview'}
                </span>
                <p className="text-slate-900 leading-relaxed">{previewRendered}</p>
              </div>
            )}
          </div>

          {/* Active toggle */}
          <label className="flex items-center gap-2.5 text-sm text-slate-700 select-none">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Enable this rule immediately after saving
          </label>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
            >
              {saving ? 'Saving…' : editingRule ? 'Save Changes' : 'Create Rule'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
