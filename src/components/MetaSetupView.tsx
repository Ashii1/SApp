import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Link2,
  LogOut,
  Plus,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  diagnoseInstagramReply,
  disconnectMetaAccount,
  fetchMetaAuthStatus,
  fetchMetaAuthUrl,
  isTrustedOAuthOrigin,
  type DiagnoseReplyResult,
} from '../lib/api';
import type { InstagramAccountSummary, MetaAuthStatus } from '../types/automation';

interface MetaSetupViewProps {
  metaStatus: MetaAuthStatus | null;
  switchingAccount: boolean;
  startAddAccount?: boolean;
  onConsumeStartAddAccount?: () => void;
  onRefreshMetaStatus: () => Promise<MetaAuthStatus | null>;
  onAccountChanged: (account: InstagramAccountSummary | null) => Promise<void>;
  onSwitchAccount: (igAccountId: string) => Promise<void>;
  onRemoveAccount: (igAccountId: string, username?: string) => Promise<void>;
}

const CONFIG_ID_STORAGE_KEY = 'sheru_meta_login_config_id';

function extractConfigIdClient(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[0-9]{1,64}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const param = parsed.searchParams.get('config_id')?.trim() || '';
    if (/^[0-9]{1,64}$/.test(param)) return param;
  } catch {
    const match = trimmed.match(/config_id=([0-9]{1,64})/);
    if (match?.[1]) return match[1];
  }
  return '';
}

export function MetaSetupView({
  metaStatus,
  switchingAccount,
  startAddAccount = false,
  onConsumeStartAddAccount,
  onRefreshMetaStatus,
  onAccountChanged,
  onSwitchAccount,
  onRemoveAccount,
}: MetaSetupViewProps) {
  const [loginMode, setLoginMode] = useState<'unified' | 'facebook' | 'instagram'>('unified');
  const [configIdInput, setConfigIdInput] = useState<string>(() => {
    try {
      return window.localStorage.getItem(CONFIG_ID_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [showAddForm, setShowAddForm] = useState<boolean>(
    !metaStatus?.connected || startAddAccount,
  );
  const [connecting, setConnecting] = useState(false);
  const [disconnectingAll, setDisconnectingAll] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [diagMessage, setDiagMessage] = useState('Thanks so much for watching!');
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResult, setDiagResult] = useState<DiagnoseReplyResult | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(!metaStatus?.connected);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (startAddAccount) {
      setShowAddForm(true);
      onConsumeStartAddAccount?.();
    }
  }, [startAddAccount, onConsumeStartAddAccount]);

  useEffect(() => {
    if (!metaStatus?.connected) {
      setShowAddForm(true);
    }
  }, [metaStatus?.connected]);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(null);
        setShowAddForm(false);
        const latest = await onRefreshMetaStatus();
        await onAccountChanged(latest?.account || null);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(event.data.error || 'Meta OAuth authentication failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onRefreshMetaStatus, onAccountChanged]);

  const handleConfigIdChange = (value: string) => {
    const extracted = extractConfigIdClient(value);
    const stored = extracted || value;
    setConfigIdInput(stored);
    try {
      if (stored.trim()) {
        window.localStorage.setItem(CONFIG_ID_STORAGE_KEY, stored.trim());
      } else {
        window.localStorage.removeItem(CONFIG_ID_STORAGE_KEY);
      }
    } catch {
      // Ignore storage failures
    }
  };

  const handleConnectInstagram = async () => {
    setOauthError(null);
    setConnecting(true);
    try {
      const resolvedConfigId = extractConfigIdClient(configIdInput);
      const { url } = await fetchMetaAuthUrl(
        loginMode,
        loginMode === 'unified' ? resolvedConfigId : undefined,
      );
      const popup = window.open(url, 'meta_oauth_popup', 'width=620,height=740');
      if (!popup) {
        setConnecting(false);
        setOauthError(
          'Your browser blocked the Meta login popup. Allow popups for this site and try again.',
        );
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        try {
          const status = await fetchMetaAuthStatus();
          if (status.connected) {
            setShowAddForm(false);
            await onRefreshMetaStatus();
            await onAccountChanged(status.account);
          }
        } catch {
          // Ignore transient close check error
        }
      }, 500);
    } catch (err) {
      setConnecting(false);
      setOauthError(err instanceof Error ? err.message : 'Unable to start Meta OAuth.');
    }
  };

  const handleDisconnectAll = async () => {
    setDisconnectingAll(true);
    setOauthError(null);
    try {
      await disconnectMetaAccount();
      await onRefreshMetaStatus();
      await onAccountChanged(null);
      setShowAddForm(true);
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Unable to disconnect accounts.');
    } finally {
      setDisconnectingAll(false);
    }
  };

  const handleRunReplyTest = async () => {
    setDiagRunning(true);
    setDiagError(null);
    setDiagResult(null);
    try {
      const res = await diagnoseInstagramReply(diagMessage);
      setDiagResult(res);
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : 'Unable to run reply test.');
    } finally {
      setDiagRunning(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const callbackUrl = metaStatus?.callbackUrl || `${window.location.origin}/auth/callback`;
  const webhookUrl = metaStatus?.webhookUrl || `${window.location.origin}/api/webhooks/instagram`;
  const secretsReady =
    Boolean(metaStatus?.configured.metaAppId) && Boolean(metaStatus?.configured.metaAppSecret);
  const parsedConfigId = extractConfigIdClient(configIdInput);
  const unifiedReady = Boolean(parsedConfigId) || Boolean(metaStatus?.configured.metaLoginConfigId);
  const canConnect = secretsReady && (loginMode !== 'unified' || unifiedReady);
  const accounts = metaStatus?.accounts || [];
  const activeAccountId = metaStatus?.account?.igAccountId || '';

  return (
    <div className="space-y-6">
      {/* Primary Accounts Card */}
      <section className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Connected Instagram Accounts
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign in with one or more Instagram Professional accounts and switch between them
              anytime without losing your setup.
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-center shrink-0">
            {accounts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAddForm((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                {showAddForm ? (
                  <>
                    <X className="w-3.5 h-3.5" />
                    Close
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    Add Account
                  </>
                )}
              </button>
            )}

            {accounts.length > 1 && (
              <button
                type="button"
                onClick={handleDisconnectAll}
                disabled={disconnectingAll}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                {disconnectingAll ? 'Signing out…' : 'Disconnect All'}
              </button>
            )}
          </div>
        </div>

        {oauthError && (
          <div className="px-6 pt-5">
            <div
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3"
            >
              {oauthError}
            </div>
          </div>
        )}

        {/* Connected Accounts List */}
        {accounts.length > 0 && (
          <div className="divide-y divide-slate-100">
            {accounts.map((acc) => {
              const isActive = acc.igAccountId === activeAccountId;
              return (
                <div
                  key={acc.igAccountId}
                  className={`px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                    isActive ? 'bg-slate-50/60' : 'hover:bg-slate-50/40'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {acc.profilePictureUrl ? (
                      <img
                        src={acc.profilePictureUrl}
                        alt={`@${acc.username}`}
                        referrerPolicy="no-referrer"
                        className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-slate-900 text-white font-display text-xs font-semibold flex items-center justify-center shrink-0">
                        {acc.username.slice(0, 2).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          @{acc.username}
                        </p>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        <span className="font-mono tabular-nums">
                          {acc.followersCount.toLocaleString()}
                        </span>{' '}
                        followers ·{' '}
                        <span className="font-mono tabular-nums">{acc.mediaCount}</span> posts
                        {acc.pageName ? ` · ${acc.pageName}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                    {!isActive && (
                      <button
                        type="button"
                        disabled={switchingAccount}
                        onClick={() => void onSwitchAccount(acc.igAccountId)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        {switchingAccount ? 'Switching…' : 'Switch to Account'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={switchingAccount}
                      onClick={() => void onRemoveAccount(acc.igAccountId, acc.username)}
                      aria-label={`Remove @${acc.username}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Connect / Add Another Instagram Account Panel */}
        {showAddForm && (
          <div
            className={`p-6 space-y-5 ${
              accounts.length > 0 ? 'border-t border-slate-100 bg-slate-50/40' : ''
            }`}
          >
            <div className="space-y-1">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                {accounts.length > 0
                  ? 'Sign in with another Instagram account'
                  : 'Connect your first Instagram account'}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed max-w-2xl">
                {accounts.length > 0
                  ? 'Your existing account stays connected. In the Meta login popup, choose or sign in to the second Instagram account you added as a tester.'
                  : 'Sign in with Meta OAuth to load your Reels, Posts, and comments. Tokens stay securely on the server.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-medium text-slate-700">Login method:</span>
              <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-lg gap-0.5">
                <button
                  type="button"
                  onClick={() => setLoginMode('unified')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    loginMode === 'unified'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Instagram Unified Login
                </button>
                <button
                  type="button"
                  onClick={() => setLoginMode('facebook')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    loginMode === 'facebook'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Facebook Page Login
                </button>
                <button
                  type="button"
                  onClick={() => setLoginMode('instagram')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    loginMode === 'instagram'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Instagram Direct
                </button>
              </div>
            </div>

            {loginMode === 'unified' && (
              <div className="max-w-xl space-y-1.5">
                <label
                  htmlFor="meta-unified-config-id"
                  className="block text-xs font-medium text-slate-700"
                >
                  Configuration ID (saved automatically for future logins)
                </label>
                <input
                  id="meta-unified-config-id"
                  type="text"
                  value={configIdInput}
                  onChange={(e) => handleConfigIdChange(e.target.value)}
                  placeholder="Paste config_id or full Login URL from Meta"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-900"
                />
                {parsedConfigId ? (
                  <p className="text-[11px] text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Configuration ID ready: <span className="font-mono">{parsedConfigId}</span>
                  </p>
                ) : metaStatus?.configured.metaLoginConfigId ? (
                  <p className="text-[11px] text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Ready from server secrets.
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Copy your configuration ID from Meta Developer Dashboard → Instagram API →
                    Unified login.
                  </p>
                )}
              </div>
            )}

            {!secretsReady && (
              <p className="text-xs text-slate-600 leading-relaxed">
                Add <span className="font-mono text-slate-900">META_APP_ID</span>,{' '}
                <span className="font-mono text-slate-900">META_APP_SECRET</span>, and{' '}
                <span className="font-mono text-slate-900">META_WEBHOOK_VERIFY_TOKEN</span> in your
                app Secrets before connecting.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleConnectInstagram}
                disabled={connecting || !canConnect}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5" />
                {connecting
                  ? 'Waiting for Meta login…'
                  : accounts.length > 0
                    ? 'Sign in Another Instagram Account'
                    : 'Connect Instagram Account'}
              </button>

              {accounts.length > 0 && (
                <p className="text-[11px] text-slate-500">
                  Make sure the new account has accepted its Meta Tester invite first.
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Collapsible Developer Setup & Diagnostics */}
      <section className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0" />
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Developer Setup &amp; Connection Test
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Webhook URLs, app secrets status, and test reply tool.
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform ${
              showAdvanced ? 'rotate-180' : ''
            }`}
          />
        </button>

        {showAdvanced && (
          <div className="border-t border-slate-100 p-6 grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Endpoints */}
            <div className="lg:col-span-7 space-y-4">
              <div>
                <h4 className="text-xs font-semibold text-slate-900">Meta App URLs</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Use these URLs in your Meta Developer App settings.
                </p>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  OAuth Redirect URI
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 overflow-x-auto whitespace-nowrap">
                    {callbackUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyValue('callback', callbackUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'callback' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Comments Webhook URL
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 overflow-x-auto whitespace-nowrap">
                    {webhookUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyValue('webhook', webhookUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'webhook' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="pt-2">
                <a
                  href="https://developers.facebook.com/apps/"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 underline underline-offset-2"
                >
                  Open Meta for Developers
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            {/* Secrets & Test Reply */}
            <div className="lg:col-span-5 space-y-5">
              <div>
                <h4 className="text-xs font-semibold text-slate-900">Server Secrets</h4>
                <dl className="divide-y divide-slate-100 text-xs mt-2">
                  {(
                    [
                      {
                        key: 'META_APP_ID',
                        ready: Boolean(metaStatus?.configured.metaAppId),
                        formatOk: metaStatus?.configured.metaAppIdValid ?? true,
                      },
                      {
                        key: 'META_APP_SECRET',
                        ready: Boolean(metaStatus?.configured.metaAppSecret),
                        formatOk: metaStatus?.configured.metaAppSecretValid ?? true,
                      },
                      {
                        key: 'META_WEBHOOK_VERIFY_TOKEN',
                        ready: Boolean(metaStatus?.configured.webhookVerifyToken),
                        formatOk: true,
                      },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.key}
                      className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                    >
                      <dt className="font-mono text-slate-700">{item.key}</dt>
                      {!item.ready ? (
                        <span className="inline-flex items-center gap-1 font-medium text-red-700">
                          <XCircle className="w-3.5 h-3.5" />
                          Missing
                        </span>
                      ) : !item.formatOk ? (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Check format
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Ready
                        </span>
                      )}
                    </div>
                  ))}
                </dl>
              </div>

              {metaStatus?.connected && (
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-900">Send 1 Test Reply</h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Verifies @{metaStatus.account?.username}&apos;s token can reply to your newest
                      comment.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={diagMessage}
                      onChange={(e) => setDiagMessage(e.target.value)}
                      placeholder="Thanks so much for watching!"
                      className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={diagRunning || !diagMessage.trim()}
                      onClick={() => void handleRunReplyTest()}
                      className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      {diagRunning ? 'Testing…' : 'Test Reply'}
                    </button>
                  </div>

                  {diagError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 break-words">
                      {diagError}
                    </div>
                  )}

                  {diagResult && (
                    <div
                      className={`p-3 rounded-lg border text-xs space-y-1 ${
                        diagResult.ok
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      <p className="font-semibold">
                        {diagResult.ok
                          ? 'Test reply sent successfully!'
                          : `Failed: ${diagResult.error || 'Unknown Meta error'}`}
                      </p>
                      {diagResult.targetComment && (
                        <p className="text-[11px] opacity-90 break-words">
                          Replied to @{diagResult.targetComment.username}: &ldquo;
                          {diagResult.targetComment.text}&rdquo;
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
