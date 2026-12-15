import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronsUpDown,
  Clapperboard,
  Home,
  ListFilter,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Power,
  RefreshCw,
  Reply,
  Settings2,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { OverviewView } from './components/OverviewView';
import { KeywordRulesView } from './components/KeywordRulesView';
import { ReelsPostsView } from './components/ReelsPostsView';
import { CommentsView } from './components/CommentsView';
import { RepliesView } from './components/RepliesView';
import { MetaSetupView } from './components/MetaSetupView';
import { RuleEditorModal } from './components/RuleEditorModal';
import { useWorkspaceData } from './hooks/useWorkspaceData';
import type { AutomationRule, InstagramAccountSummary, InstagramMediaItem } from './types/automation';
import type { RuleDraftInput } from './lib/validation';

type NavTab = 'overview' | 'media' | 'rules' | 'comments' | 'replies' | 'setup';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: 'overview', label: 'Home', icon: Home },
  { id: 'media', label: 'Reels & Posts', icon: Clapperboard },
  { id: 'rules', label: 'Rules', icon: ListFilter },
  { id: 'comments', label: 'Comments', icon: MessageSquare },
  { id: 'replies', label: 'Replies', icon: Reply },
  { id: 'setup', label: 'Instagram', icon: Settings2 },
];

const TAB_TITLES: Record<NavTab, string> = {
  overview: 'Home',
  media: 'Reels & Posts',
  rules: 'Reply Rules',
  comments: 'Comments',
  replies: 'Replies',
  setup: 'Instagram Accounts',
};

interface AccountSwitcherProps {
  activeAccount: InstagramAccountSummary | null;
  accounts: InstagramAccountSummary[];
  switching: boolean;
  onSelect: (igAccountId: string) => Promise<void>;
  onAddAccount: () => void;
}

function SidebarAccountSwitcher({
  activeAccount,
  accounts,
  switching,
  onSelect,
  onAddAccount,
}: AccountSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  return (
    <div ref={containerRef} className="relative px-3 pt-3 pb-1">
      <button
        type="button"
        disabled={switching}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl border border-slate-200/90 bg-slate-50/70 hover:bg-slate-100/80 transition-colors text-left"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {activeAccount?.profilePictureUrl ? (
            <img
              src={activeAccount.profilePictureUrl}
              alt={`@${activeAccount.username}`}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-slate-900 text-white font-display text-[11px] font-semibold flex items-center justify-center shrink-0">
              {activeAccount ? activeAccount.username.slice(0, 2).toUpperCase() : 'IG'}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900 truncate">
              {activeAccount ? `@${activeAccount.username}` : 'No Instagram linked'}
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              {switching
                ? 'Switching…'
                : accounts.length > 1
                  ? `${accounts.length} accounts connected`
                  : activeAccount
                    ? 'Active account'
                    : 'Click to connect'}
            </p>
          </div>
        </div>
        <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      </button>

      {open && (
        <div className="absolute left-3 right-3 top-full mt-1.5 z-30 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 overflow-hidden">
          {accounts.length > 0 && (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
              {accounts.map((acc) => {
                const isCurrent = acc.igAccountId === activeAccount?.igAccountId;
                return (
                  <button
                    key={acc.igAccountId}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!isCurrent) void onSelect(acc.igAccountId);
                    }}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition-colors ${
                      isCurrent ? 'bg-slate-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {acc.profilePictureUrl ? (
                        <img
                          src={acc.profilePictureUrl}
                          alt={`@${acc.username}`}
                          referrerPolicy="no-referrer"
                          className="w-7 h-7 rounded-full object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-slate-800 text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                          {acc.username.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">
                          @{acc.username}
                        </p>
                        <p className="text-[11px] text-slate-400 font-mono tabular-nums truncate">
                          {acc.mediaCount} posts
                        </p>
                      </div>
                    </div>
                    {isCurrent && <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}

          <div className={accounts.length > 0 ? 'border-t border-slate-100 mt-1 pt-1 px-1.5' : 'px-1.5'}>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onAddAccount();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-slate-700 hover:text-slate-950 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              {accounts.length > 0 ? 'Add another account' : 'Connect Instagram'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function WorkspaceShell() {
  const {
    user,
    authReady,
    authError,
    signInWithGoogle,
    signOutWorkspace,
    settings,
    rules,
    logs,
    allLogs,
    loadingWorkspace,
    metaStatus,
    switchingAccount,
    refreshMetaStatus,
    switchInstagramAccount,
    removeInstagramAccount,
    mediaItems,
    mediaLoading,
    mediaError,
    loadInstagramMedia,
    toastMessage,
    toggleMasterAutomation,
    updateWorkspaceSettings,
    selectSingleMediaForAutoReply,
    addMediaToAutoReply,
    unlockAllMediaForAutoReply,
    updateSelectedMediaReplyText,
    syncInstagramMeta,
    createRule,
    updateRule,
    toggleRule,
    deleteRule,
    recordLogEntry,
    sendManualReplyToComment,
    deleteLogEntry,
    loadStarterRules,
    drainWebhookEvents,
    scanningComments,
    scanCommentsNow,
  } = useWorkspaceData();

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [repliesSearchQuery, setRepliesSearchQuery] = useState('');
  const [openAddAccountForm, setOpenAddAccountForm] = useState(false);

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AutomationRule | null>(null);
  const [presetMedia, setPresetMedia] = useState<InstagramMediaItem | null>(null);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <p className="text-sm text-slate-500">Loading workspace…</p>
      </div>
    );
  }

  if (!user) {
    return <AuthGate onSignIn={() => void signInWithGoogle()} error={authError} />;
  }

  const openNewRuleModal = (media?: InstagramMediaItem) => {
    setEditingRule(null);
    setPresetMedia(media || null);
    setRuleModalOpen(true);
  };

  const openEditRuleModal = (rule: AutomationRule) => {
    setEditingRule(rule);
    setPresetMedia(null);
    setRuleModalOpen(true);
  };

  const handleSaveRule = async (draft: RuleDraftInput, editingId?: string) => {
    if (editingId) {
      return updateRule(editingId, draft);
    }
    return createRule(draft);
  };

  const handleOpenAddInstagramAccount = () => {
    setOpenAddAccountForm(true);
    setActiveTab('setup');
    setMobileNavOpen(false);
  };

  const isEnabled = Boolean(settings?.automationEnabled);
  const activeSelectedCount = rules.filter(
    (r) => r.enabled && r.scope === 'media' && r.mediaId.trim().length > 0,
  ).length;
  const repliedCount = logs.filter((l) => l.status === 'replied').length;

  const getNavCount = (tabId: NavTab): { value: number; highlight?: boolean } | null => {
    if (tabId === 'media' && activeSelectedCount > 0) {
      return { value: activeSelectedCount, highlight: true };
    }
    if (tabId === 'comments' && logs.length > 0) {
      return { value: logs.length };
    }
    if (tabId === 'replies' && repliedCount > 0) {
      return { value: repliedCount, highlight: true };
    }
    if (tabId === 'setup' && (metaStatus?.accounts.length || 0) > 1) {
      return { value: metaStatus!.accounts.length };
    }
    return null;
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[248px] lg:shrink-0 bg-white border-r border-slate-200/90 sticky top-0 h-screen justify-between">
        <div>
          <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-100">
            <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true" className="shrink-0">
              <rect width="28" height="28" rx="7" fill="#0F172A" />
              <path
                d="M8 10.5C8 9.11929 9.11929 8 10.5 8H17.5C18.8807 8 20 9.11929 20 10.5V15.5C20 16.8807 18.8807 18 17.5 18H13L9.5 21V18H10.5C9.11929 18 8 16.8807 8 15.5V10.5Z"
                stroke="white"
                strokeWidth="1.75"
                strokeLinejoin="round"
              />
              <path d="M11.5 12.25H16.5" stroke="white" strokeWidth="1.75" strokeLinecap="round" />
              <path d="M11.5 14.75H14.5" stroke="white" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
            <span className="font-display text-sm font-semibold tracking-tight text-slate-900 whitespace-nowrap">
              Sheru Auto Reply
            </span>
          </div>

          <SidebarAccountSwitcher
            activeAccount={metaStatus?.account || null}
            accounts={metaStatus?.accounts || []}
            switching={switchingAccount}
            onSelect={switchInstagramAccount}
            onAddAccount={handleOpenAddInstagramAccount}
          />

          <nav aria-label="Primary navigation" className="p-3 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const count = getNavCount(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 text-sm rounded-lg transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 text-white font-medium'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {count && (
                    <span
                      className={`text-xs font-mono tabular-nums ${
                        active
                          ? 'text-slate-300'
                          : count.highlight
                            ? 'text-emerald-700 font-medium'
                            : 'text-slate-400'
                      }`}
                    >
                      {count.value}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-100 space-y-2.5">
          <div className="px-1 text-xs">
            <p className="font-medium text-slate-900 truncate">
              {user.displayName || 'Workspace Owner'}
            </p>
            <p className="text-slate-500 truncate mt-0.5">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void signOutWorkspace()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200/80 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Switch Google / Sign out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/35"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-68 max-w-[84vw] bg-white h-full border-r border-slate-200 flex flex-col justify-between">
            <div>
              <div className="h-14 px-4 flex items-center justify-between border-b border-slate-100">
                <span className="font-display text-sm font-semibold text-slate-900">
                  Sheru Auto Reply
                </span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation"
                  className="p-2 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <SidebarAccountSwitcher
                activeAccount={metaStatus?.account || null}
                accounts={metaStatus?.accounts || []}
                switching={switchingAccount}
                onSelect={async (id) => {
                  await switchInstagramAccount(id);
                  setMobileNavOpen(false);
                }}
                onAddAccount={handleOpenAddInstagramAccount}
              />

              <nav className="p-3 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  const count = getNavCount(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 text-sm rounded-lg transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-slate-900 text-white font-medium'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </span>
                      {count && (
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            active
                              ? 'text-slate-300'
                              : count.highlight
                                ? 'text-emerald-700 font-medium'
                                : 'text-slate-400'
                          }`}
                        >
                          {count.value}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="p-4 border-t border-slate-100 space-y-3">
              <p className="text-xs text-slate-500 truncate">{user.email}</p>
              <button
                type="button"
                onClick={() => void signOutWorkspace()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                Switch Google / Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Minimal Top Bar */}
        <header className="h-16 bg-white border-b border-slate-200/90 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-base font-semibold text-slate-900 truncate">
              {TAB_TITLES[activeTab]}
            </h1>
            {metaStatus?.connected && metaStatus.account && activeTab !== 'setup' && (
              <span className="hidden sm:inline-flex items-center gap-2 text-xs text-slate-500 truncate">
                <span aria-hidden="true">·</span>
                <span className="truncate">@{metaStatus.account.username}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {metaStatus?.connected && (
              <button
                type="button"
                disabled={!isEnabled || scanningComments || loadingWorkspace || !settings}
                title={!isEnabled ? 'Turn Auto-Reply On to check comments' : 'Check for new comments now'}
                onClick={() => void scanCommentsNow()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${scanningComments ? 'animate-spin' : ''}`} />
                {scanningComments ? 'Checking…' : 'Check Now'}
              </button>
            )}
            <button
              type="button"
              disabled={loadingWorkspace || !settings}
              onClick={() => void toggleMasterAutomation()}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                isEnabled
                  ? 'bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800'
                  : 'bg-slate-900 text-white border-slate-900 hover:bg-slate-800'
              }`}
            >
              <Power className="w-3.5 h-3.5 shrink-0" />
              {isEnabled ? 'Auto-Reply On' : 'Auto-Reply Off'}
            </button>
          </div>
        </header>

        {/* Inline Toast Banner */}
        {toastMessage && (
          <div className="px-4 sm:px-8 pt-5 max-w-6xl w-full mx-auto">
            <div
              role="status"
              className={`px-4 py-3 rounded-xl border text-xs font-medium ${
                toastMessage.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : toastMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-white border-slate-200 text-slate-700'
              }`}
            >
              {toastMessage.text}
            </div>
          </div>
        )}

        {/* Viewport Body */}
        <main className="flex-1 px-4 sm:px-8 py-6 sm:py-8 max-w-6xl w-full mx-auto">
          {loadingWorkspace || !settings ? (
            <div className="space-y-6 animate-pulse">
              <div className="h-24 bg-white border border-slate-200 rounded-2xl" />
              <div className="h-72 bg-white border border-slate-200 rounded-2xl" />
            </div>
          ) : activeTab === 'overview' ? (
            <OverviewView
              settings={settings}
              rules={rules}
              logs={logs}
              metaStatus={metaStatus}
              mediaItems={mediaItems}
              onSaveSettings={updateWorkspaceSettings}
              onSelectSingleMedia={selectSingleMediaForAutoReply}
              onUnlockAllMedia={unlockAllMediaForAutoReply}
              onUpdateSelectedMediaReplyText={updateSelectedMediaReplyText}
              onEditRule={openEditRuleModal}
              onToggleRule={toggleRule}
              onRecordSimulationLog={recordLogEntry}
              onOpenNewRule={() => openNewRuleModal()}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          ) : activeTab === 'rules' ? (
            <KeywordRulesView
              rules={rules}
              onCreateNew={() => openNewRuleModal()}
              onEdit={openEditRuleModal}
              onToggle={toggleRule}
              onDelete={deleteRule}
              onLoadStarters={loadStarterRules}
            />
          ) : activeTab === 'media' ? (
            <ReelsPostsView
              metaStatus={metaStatus}
              mediaItems={mediaItems}
              mediaLoading={mediaLoading || switchingAccount}
              mediaError={mediaError}
              rules={rules}
              automationEnabled={isEnabled}
              scanningComments={scanningComments}
              onScanMediaComments={(mediaId) => scanCommentsNow(mediaId)}
              onScanAllSelected={() => scanCommentsNow()}
              onSelectOnlyMedia={selectSingleMediaForAutoReply}
              onAddMediaToAutoReply={addMediaToAutoReply}
              onUnlockAllMedia={unlockAllMediaForAutoReply}
              onRefreshMedia={loadInstagramMedia}
              onCreateRuleForMedia={(media) => openNewRuleModal(media)}
              onEditRule={openEditRuleModal}
              onToggleRule={toggleRule}
              onGoToSetup={() => setActiveTab('setup')}
            />
          ) : activeTab === 'comments' ? (
            <CommentsView
              logs={logs}
              allLogs={allLogs}
              activeAccountUsername={metaStatus?.account?.username || settings.igUsername}
              connectedAccountCount={metaStatus?.accounts.length || 1}
              mediaItems={mediaItems}
              metaConnected={Boolean(metaStatus?.connected)}
              automationEnabled={isEnabled}
              scanningComments={scanningComments}
              onScanComments={() => scanCommentsNow()}
              onSyncWebhooks={() => drainWebhookEvents(true)}
              onSendManualReply={sendManualReplyToComment}
              onDeleteLog={deleteLogEntry}
              onViewInReplies={(query) => {
                setRepliesSearchQuery(query);
                setActiveTab('replies');
              }}
            />
          ) : activeTab === 'replies' ? (
            <RepliesView
              logs={logs}
              allLogs={allLogs}
              activeAccountUsername={metaStatus?.account?.username || settings.igUsername}
              connectedAccountCount={metaStatus?.accounts.length || 1}
              mediaItems={mediaItems}
              initialSearch={repliesSearchQuery}
              onClearInitialSearch={() => setRepliesSearchQuery('')}
              onSyncWebhooks={() => drainWebhookEvents(true)}
              onDeleteLog={deleteLogEntry}
            />
          ) : (
            <MetaSetupView
              metaStatus={metaStatus}
              switchingAccount={switchingAccount}
              startAddAccount={openAddAccountForm}
              onConsumeStartAddAccount={() => setOpenAddAccountForm(false)}
              onRefreshMetaStatus={refreshMetaStatus}
              onAccountChanged={syncInstagramMeta}
              onSwitchAccount={switchInstagramAccount}
              onRemoveAccount={removeInstagramAccount}
            />
          )}
        </main>
      </div>

      {/* Create / Edit Rule Modal */}
      <RuleEditorModal
        open={ruleModalOpen}
        editingRule={editingRule}
        presetMedia={presetMedia}
        defaultReplyTemplate={settings?.defaultReplyTemplate}
        mediaItems={mediaItems}
        onClose={() => setRuleModalOpen(false)}
        onSave={handleSaveRule}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceShell />
    </ErrorBoundary>
  );
}
