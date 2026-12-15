import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { createServer as createViteServer } from 'vite';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteMetaSession,
  findConnectedMetaAccountById,
  getAllConnectedMetaAccounts,
  getMetaSession,
  getMostRecentActiveMetaAccount,
  getRedirectUri,
  getWebhookUrl,
  isAllowedRequestOrigin,
  mergeMetaSessionAccounts,
  removeMetaAccountFromSession,
  renderOAuthCallbackHtml,
  sanitizeAccountForClient,
  timingSafeEqualString,
  updateActiveMetaAccount,
  verifyMetaWebhookSignature,
  type ConnectedInstagramAccount,
  type OAuthProviderMode,
} from './server/oauthHelpers.ts';
import {
  buildReplyDedupKey,
  evaluateCommentAutomation,
  getLockedSelectedMediaIds,
  type EngineRule,
  type EngineSettings,
  type IncomingCommentEvent,
} from './server/ruleEngine.ts';
import {
  acknowledgeWebhookLogs,
  automationRuntime,
  canAccountSendHourlyReply,
  cancelAccountPendingActivity,
  enqueueWebhookLog,
  getAccountHourlyCount,
  getAccountRuntime,
  recordAccountProcessedComment,
  recordAccountReplySent,
  recordAccountSeenSkippedComment,
  registerAccountTimer,
  setActiveWebhookAccount,
  syncAccountAutomationConfig,
  unregisterAccountTimer,
} from './server/automationStore.ts';

dotenv.config();

const META_GRAPH_VERSION = 'v21.0';
const IG_OAUTH_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const IG_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const IG_GRAPH_BASE = `https://graph.instagram.com/${META_GRAPH_VERSION}`;
const IG_SCOPES = ['instagram_business_basic', 'instagram_business_manage_comments'].join(',');

const FB_OAUTH_AUTHORIZE_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;
const FB_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const FB_SCOPES = [
  'instagram_basic',
  'instagram_manage_comments',
  'pages_show_list',
  'pages_read_engagement',
].join(',');

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const app = express();
// Trust Nginx TLS proxy so Secure + SameSite=None cookies are emitted cleanly inside the AI Studio iframe
app.set('trust proxy', 1);

app.use(
  express.json({
    limit: '512kb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = buf;
    },
  }),
);
app.use(cookieParser());

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function cleanSecretEnv(name: string): string {
  const raw = process.env[name];
  if (!raw) return '';
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

function isNumericGraphId(value: string): boolean {
  return /^[0-9]{1,64}$/.test(value);
}

function extractNumericConfigId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isNumericGraphId(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const param = parsed.searchParams.get('config_id')?.trim() || '';
    if (isNumericGraphId(param)) return param;
  } catch {
    // Not a URL — try matching config_id=<digits>
    const match = trimmed.match(/config_id=([0-9]{1,64})/);
    if (match?.[1]) return match[1];
  }
  return '';
}

type MetaErrorPayload = {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
  };
  error_message?: string;
};

async function fetchMetaJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  const rawText = await resp.text();
  let data: (T & MetaErrorPayload) | null = null;
  try {
    data = JSON.parse(rawText) as T & MetaErrorPayload;
  } catch {
    data = null;
  }
  if (!resp.ok || !data) {
    const errPayload: MetaErrorPayload | null = data;
    const baseMsg =
      errPayload?.error?.error_user_msg ||
      errPayload?.error?.message ||
      errPayload?.error_message ||
      `Meta Graph API error (${resp.status})`;
    const codeSuffix =
      errPayload?.error?.code !== undefined
        ? ` [code ${errPayload.error.code}${errPayload.error.error_subcode ? `/${errPayload.error.error_subcode}` : ''}]`
        : '';
    throw new Error(`${baseMsg}${codeSuffix}`);
  }
  return data;
}

async function sendInstagramCommentReply(
  commentId: string,
  replyMessage: string,
  accessToken: string,
  provider: OAuthProviderMode = 'unified',
): Promise<{ id: string }> {
  if (!isNumericGraphId(commentId)) {
    throw new Error('Invalid Instagram comment ID format.');
  }
  const params = new URLSearchParams({
    message: replyMessage,
    access_token: accessToken,
  });
  const base = provider === 'instagram' ? IG_GRAPH_BASE : FB_GRAPH_BASE;
  const url = `${base}/${encodeURIComponent(commentId)}/replies?${params.toString()}`;
  return fetchMetaJson<{ id: string }>(url, {
    method: 'POST',
  });
}

// -----------------------------------------------------------------------------
// 1. Instagram & Meta OAuth Routes (Popup-based flow per AI Studio iframe requirements)
// -----------------------------------------------------------------------------

app.get('/api/auth/url', (req, res) => {
  const appId = cleanSecretEnv('META_APP_ID');
  const appSecret = cleanSecretEnv('META_APP_SECRET');
  if (!appId || !appSecret) {
    res.status(400).json({
      error:
        'META_APP_ID and META_APP_SECRET must be configured in AI Studio Settings > Secrets before connecting Instagram.',
    });
    return;
  }

  const rawMode = req.query['mode'];
  const mode: OAuthProviderMode =
    rawMode === 'facebook' ? 'facebook' : rawMode === 'instagram' ? 'instagram' : 'unified';

  if (mode === 'unified') {
    const queryConfig = typeof req.query['configId'] === 'string' ? req.query['configId'] : '';
    const resolvedConfigId =
      extractNumericConfigId(queryConfig) ||
      extractNumericConfigId(cleanSecretEnv('META_LOGIN_CONFIG_ID'));
    if (!resolvedConfigId) {
      res.status(400).json({
        error:
          'Paste your Unified Login Configuration ID (or the generated Login URL from Meta > Instagram API > API setup with Unified login) before connecting.',
      });
      return;
    }

    const { state, nonce } = createOAuthState('unified');
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: appId,
      config_id: resolvedConfigId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      override_default_response_type: 'true',
      display: 'popup',
      prompt: 'login',
      state,
    });
    res.json({ url: `${FB_OAUTH_AUTHORIZE_URL}?${params.toString()}` });
    return;
  }

  const { state, nonce } = createOAuthState(mode);
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_BASE,
    maxAge: 10 * 60 * 1000,
  });

  if (mode === 'facebook') {
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: FB_SCOPES,
      auth_type: 'rerequest',
      state,
    });
    res.json({ url: `${FB_OAUTH_AUTHORIZE_URL}?${params.toString()}` });
    return;
  }

  const params = new URLSearchParams({
    enable_fb_login: '0',
    force_authentication: '1',
    client_id: appId,
    redirect_uri: getRedirectUri('/auth/callback'),
    response_type: 'code',
    scope: IG_SCOPES,
    state,
  });

  res.json({ url: `${IG_OAUTH_AUTHORIZE_URL}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const errorReason =
    typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
  const rawCode = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const code = rawCode ? rawCode.replace(/#_$/, '') : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  const stateCheck = consumeOAuthState(state, stateNonce);
  if (error || !code || !stateCheck.valid) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, errorReason || error || 'Invalid OAuth state'));
    return;
  }

  const appId = cleanSecretEnv('META_APP_ID');
  const appSecret = cleanSecretEnv('META_APP_SECRET');

  try {
    if (stateCheck.provider === 'instagram') {
      // Direct Instagram API with Instagram Login
      const tokenResp = await fetchMetaJson<{
        access_token?: string;
        user_id?: string | number;
        data?: Array<{ access_token?: string; user_id?: string | number }>;
      }>(IG_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: appId,
          client_secret: appSecret,
          grant_type: 'authorization_code',
          redirect_uri: getRedirectUri('/auth/callback'),
          code,
        }),
      });

      const shortToken = tokenResp.access_token || tokenResp.data?.[0]?.access_token;
      const fallbackUserId = String(tokenResp.user_id || tokenResp.data?.[0]?.user_id || '');
      if (!shortToken) {
        throw new Error('Instagram did not return an access token.');
      }

      // Exchange for 60-day long-lived Instagram User Access Token
      let igAccessToken = shortToken;
      try {
        const longParams = new URLSearchParams({
          grant_type: 'ig_exchange_token',
          client_secret: appSecret,
          access_token: shortToken,
        });
        const longLived = await fetchMetaJson<{ access_token?: string }>(
          `https://graph.instagram.com/access_token?${longParams.toString()}`,
        );
        if (longLived.access_token) {
          igAccessToken = longLived.access_token;
        }
      } catch {
        // Keep short-lived token if long-lived exchange is unavailable
      }

      // Fetch Instagram Professional account details
      const profileParams = new URLSearchParams({
        fields: 'user_id,id,username,name,account_type,profile_picture_url,followers_count,media_count',
        access_token: igAccessToken,
      });
      const profile = await fetchMetaJson<{
        user_id?: string;
        id?: string;
        username?: string;
        name?: string;
        account_type?: string;
        profile_picture_url?: string;
        followers_count?: number;
        media_count?: number;
      }>(`${IG_GRAPH_BASE}/me?${profileParams.toString()}`);

      const igAccountId = String(profile.user_id || profile.id || fallbackUserId);
      const igAccount: ConnectedInstagramAccount = {
        provider: 'instagram',
        igAccountId,
        username: profile.username || profile.name || `ig_${igAccountId}`,
        name: profile.name || profile.username || 'Instagram Professional',
        accountType: profile.account_type || 'BUSINESS',
        profilePictureUrl: profile.profile_picture_url || '',
        followersCount: typeof profile.followers_count === 'number' ? profile.followers_count : 0,
        mediaCount: typeof profile.media_count === 'number' ? profile.media_count : 0,
        pageId: '',
        pageName: 'Instagram Direct Login',
        pageAccessToken: igAccessToken,
      };

      const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const merged = mergeMetaSessionAccounts(existingSid, [igAccount], igAccessToken);
      setActiveWebhookAccount(merged.activeAccount);

      res.cookie(SESSION_COOKIE_NAME, merged.sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
      return;
    }

    if (stateCheck.provider === 'unified') {
      // Instagram API with Unified Login (Facebook Login for Business -> System-user access token)
      const tokenParams = new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: getRedirectUri('/auth/callback'),
        code,
      });
      const tokenResp = await fetchMetaJson<{ access_token?: string }>(
        `${FB_GRAPH_BASE}/oauth/access_token?${tokenParams.toString()}`,
      );
      const suat = tokenResp.access_token;
      if (!suat) {
        throw new Error('Meta did not return a System-user access token.');
      }

      type UnifiedIgNode = {
        id: string;
        username?: string;
        name?: string;
        profile_picture_url?: string;
        followers_count?: number;
        media_count?: number;
      };

      const igAccounts: ConnectedInstagramAccount[] = [];
      let assignedNodes: UnifiedIgNode[] = [];
      try {
        const assignedParams = new URLSearchParams({
          fields: 'id,username,name,profile_picture_url,followers_count,media_count',
          access_token: suat,
        });
        const assignedResp = await fetchMetaJson<{ data?: UnifiedIgNode[] }>(
          `${FB_GRAPH_BASE}/me/assigned_instagram_accounts?${assignedParams.toString()}`,
        );
        assignedNodes = assignedResp.data || [];
      } catch {
        // Fallback to minimal fields if optional profile fields are restricted on the edge
        try {
          const minimalParams = new URLSearchParams({
            fields: 'id,username',
            access_token: suat,
          });
          const assignedResp = await fetchMetaJson<{ data?: UnifiedIgNode[] }>(
            `${FB_GRAPH_BASE}/me/assigned_instagram_accounts?${minimalParams.toString()}`,
          );
          assignedNodes = assignedResp.data || [];
        } catch {
          assignedNodes = [];
        }
      }

      for (const node of assignedNodes) {
        let enriched = node;
        if (!node.username || node.followers_count === undefined) {
          try {
            const detailParams = new URLSearchParams({
              fields: 'id,username,name,profile_picture_url,followers_count,media_count',
              access_token: suat,
            });
            enriched = await fetchMetaJson<UnifiedIgNode>(
              `${FB_GRAPH_BASE}/${encodeURIComponent(node.id)}?${detailParams.toString()}`,
            );
          } catch {
            // Keep minimal node details
          }
        }
        igAccounts.push({
          provider: 'unified',
          igAccountId: enriched.id || node.id,
          username: enriched.username || node.username || enriched.name || `ig_${node.id}`,
          name: enriched.name || enriched.username || node.username || 'Instagram Professional',
          accountType: 'BUSINESS',
          profilePictureUrl: enriched.profile_picture_url || '',
          followersCount: typeof enriched.followers_count === 'number' ? enriched.followers_count : 0,
          mediaCount: typeof enriched.media_count === 'number' ? enriched.media_count : 0,
          pageId: '',
          pageName: 'Instagram Unified Login',
          pageAccessToken: suat,
        });
      }

      // Fallback: if no direct assigned_instagram_accounts returned, also inspect /me/accounts
      if (igAccounts.length === 0) {
        try {
          const igFieldSpec = 'id,username,name,profile_picture_url,followers_count,media_count';
          const accountsParams = new URLSearchParams({
            fields: `id,name,access_token,instagram_business_account{${igFieldSpec}},connected_instagram_account{${igFieldSpec}}`,
            access_token: suat,
          });
          const pagesResp = await fetchMetaJson<{
            data?: Array<{
              id: string;
              name: string;
              access_token?: string;
              instagram_business_account?: UnifiedIgNode;
              connected_instagram_account?: UnifiedIgNode;
            }>;
          }>(`${FB_GRAPH_BASE}/me/accounts?${accountsParams.toString()}`);

          for (const page of pagesResp.data || []) {
            const ig = page.instagram_business_account || page.connected_instagram_account;
            if (ig?.id) {
              igAccounts.push({
                provider: 'unified',
                igAccountId: ig.id,
                username: ig.username || ig.name || `ig_${ig.id}`,
                name: ig.name || ig.username || 'Instagram Professional',
                accountType: page.instagram_business_account ? 'BUSINESS' : 'CREATOR',
                profilePictureUrl: ig.profile_picture_url || '',
                followersCount: typeof ig.followers_count === 'number' ? ig.followers_count : 0,
                mediaCount: typeof ig.media_count === 'number' ? ig.media_count : 0,
                pageId: page.id,
                pageName: page.name || 'Instagram Unified Login',
                pageAccessToken: page.access_token || suat,
              });
            }
          }
        } catch {
          // Ignore fallback errors if Pages permission was not part of the Unified Login configuration
        }
      }

      if (igAccounts.length === 0) {
        res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              'Meta login succeeded, but 0 Instagram accounts were shared with this app. Click Connect again and make sure your Instagram Professional account is selected in the Meta permission prompt (and added as an Instagram Tester in App Roles if the app is in Development mode).',
            ),
          );
        return;
      }

      const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const merged = mergeMetaSessionAccounts(existingSid, igAccounts, suat);
      const primaryAccount = merged.activeAccount;
      setActiveWebhookAccount(primaryAccount);

      // Best-effort subscribe the IG account to comments webhooks automatically
      try {
        const subParams = new URLSearchParams({
          subscribed_fields: 'comments',
          access_token: primaryAccount.pageAccessToken,
        });
        await fetch(
          `${FB_GRAPH_BASE}/${encodeURIComponent(primaryAccount.igAccountId)}/subscribed_apps?${subParams.toString()}`,
          { method: 'POST' },
        );
      } catch {
        // Non-blocking: active comment polling still works even before webhooks are enabled
      }

      res.cookie(SESSION_COOKIE_NAME, merged.sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
      return;
    }

    // Facebook Login for Business flow (linked Facebook Page -> IG Business Account)
    const tokenParams = new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      redirect_uri: getRedirectUri('/auth/callback'),
      code,
    });
    const shortLived = await fetchMetaJson<{ access_token?: string }>(
      `${FB_GRAPH_BASE}/oauth/access_token?${tokenParams.toString()}`,
    );
    if (!shortLived.access_token) {
      throw new Error('Meta did not return an access token.');
    }

    let userAccessToken = shortLived.access_token;
    try {
      const longParams = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortLived.access_token,
      });
      const longLived = await fetchMetaJson<{ access_token?: string }>(
        `${FB_GRAPH_BASE}/oauth/access_token?${longParams.toString()}`,
      );
      if (longLived.access_token) {
        userAccessToken = longLived.access_token;
      }
    } catch {
      // Fall back to short-lived token
    }

    const igFieldSpec = 'id,username,name,profile_picture_url,followers_count,media_count';
    const accountsParams = new URLSearchParams({
      fields: `id,name,access_token,instagram_business_account{${igFieldSpec}},connected_instagram_account{${igFieldSpec}}`,
      access_token: userAccessToken,
    });
    type GraphIgNode = {
      id: string;
      username?: string;
      name?: string;
      profile_picture_url?: string;
      followers_count?: number;
      media_count?: number;
    };
    const pagesResp = await fetchMetaJson<{
      data?: Array<{
        id: string;
        name: string;
        access_token?: string;
        instagram_business_account?: GraphIgNode;
        connected_instagram_account?: GraphIgNode;
      }>;
    }>(`${FB_GRAPH_BASE}/me/accounts?${accountsParams.toString()}`);

    const pages = pagesResp.data || [];
    const igAccounts: ConnectedInstagramAccount[] = [];
    for (const page of pages) {
      const ig = page.instagram_business_account || page.connected_instagram_account;
      if (ig?.id && page.access_token) {
        igAccounts.push({
          provider: 'facebook',
          igAccountId: ig.id,
          username: ig.username || ig.name || `ig_${ig.id}`,
          name: ig.name || ig.username || 'Instagram Professional',
          accountType: page.instagram_business_account ? 'BUSINESS' : 'CREATOR',
          profilePictureUrl: ig.profile_picture_url || '',
          followersCount: typeof ig.followers_count === 'number' ? ig.followers_count : 0,
          mediaCount: typeof ig.media_count === 'number' ? ig.media_count : 0,
          pageId: page.id,
          pageName: page.name || 'Facebook Page',
          pageAccessToken: page.access_token,
        });
      }
    }

    if (igAccounts.length === 0) {
      const detail =
        pages.length === 0
          ? 'Facebook returned 0 Pages for this login. Click Connect again, select "Opt in to current Pages only" (or Edit Settings), and make sure BOTH your Facebook Page and linked Instagram Professional account are checked.'
          : `Found Facebook Page(s) (${pages.map((p) => p.name).join(', ')}), but none have an Instagram Professional (Business/Creator) account linked yet. Link your Instagram account to one of these Pages in Instagram Settings > Account > Sharing to other apps / Meta Business Suite, then retry.`;
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, detail));
      return;
    }

    const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const merged = mergeMetaSessionAccounts(existingSid, igAccounts, userAccessToken);
    setActiveWebhookAccount(merged.activeAccount);

    res.cookie(SESSION_COOKIE_NAME, merged.sessionId, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'OAuth token exchange failed';
    const isClientSecretError = rawMessage.toLowerCase().includes('client secret');
    if (isClientSecretError) {
      console.warn('Meta OAuth rejected META_APP_SECRET for the configured META_APP_ID.');
    } else {
      console.error('OAuth callback error:', err);
    }
    const friendlyMessage = isClientSecretError
      ? 'Meta rejected META_APP_SECRET for this META_APP_ID. Open Meta App Settings > Basic (for Facebook Login) or Instagram > API setup with Instagram login (for Direct Login), click Show, copy the 32-character App Secret into AI Studio Settings > Secrets, and retry.'
      : rawMessage;
    res
      .status(isClientSecretError ? 400 : 500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, friendlyMessage));
  }
});

app.get('/api/auth/status', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const activeAccount =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  if (activeAccount && !automationRuntime.activeIgAccount) {
    setActiveWebhookAccount(activeAccount);
  }

  const metaAppId = cleanSecretEnv('META_APP_ID');
  const metaAppSecret = cleanSecretEnv('META_APP_SECRET');
  const verifyToken = cleanSecretEnv('META_WEBHOOK_VERIFY_TOKEN');
  const loginConfigId = extractNumericConfigId(cleanSecretEnv('META_LOGIN_CONFIG_ID'));

  const acctState = getAccountRuntime(activeAccount?.igAccountId);

  res.json({
    configured: {
      metaAppId: Boolean(metaAppId),
      metaAppSecret: Boolean(metaAppSecret),
      webhookVerifyToken: Boolean(verifyToken),
      metaLoginConfigId: Boolean(loginConfigId),
      metaAppIdValid: isNumericGraphId(metaAppId),
      metaAppSecretValid: /^[a-f0-9]{32}$/i.test(metaAppSecret),
    },
    connected: Boolean(activeAccount),
    account: activeAccount ? sanitizeAccountForClient(activeAccount) : null,
    accounts: session ? session.accounts.map(sanitizeAccountForClient) : [],
    callbackUrl: getRedirectUri('/auth/callback'),
    webhookUrl: getWebhookUrl(),
    webhookStats: {
      totalReceived: automationRuntime.totalWebhooksReceived,
      lastWebhookAtIso: automationRuntime.lastWebhookAtIso,
      dedupeCacheSize: acctState.processedCommentIds.size,
      activeRulesLoaded: acctState.rules.filter((r) => r.enabled).length,
      repliesLastHour: getAccountHourlyCount(activeAccount?.igAccountId),
      replyWindowHours: acctState.settings.replyWindowHours ?? 24,
      lastScanAtIso: acctState.lastScanAtIso,
      pendingScheduledReplies: acctState.pendingScheduledReplies,
      automationEnabled: acctState.settings.automationEnabled,
    },
  });
});

app.post('/api/auth/select-account', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const igAccountId = typeof req.body?.igAccountId === 'string' ? req.body.igAccountId : '';
  if (!sid || !isNumericGraphId(igAccountId)) {
    res.status(400).json({ error: 'Invalid account selection.' });
    return;
  }
  const updated = updateActiveMetaAccount(sid, igAccountId);
  if (!updated) {
    res.status(404).json({ error: 'Instagram account not found in current session.' });
    return;
  }
  setActiveWebhookAccount(updated);
  res.json({ account: sanitizeAccountForClient(updated) });
});

app.post('/api/auth/remove-account', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const igAccountId = typeof req.body?.igAccountId === 'string' ? req.body.igAccountId : '';
  if (!sid || !isNumericGraphId(igAccountId)) {
    res.status(400).json({ error: 'Invalid Instagram account ID.' });
    return;
  }
  const result = removeMetaAccountFromSession(sid, igAccountId);
  if (!result.removed) {
    res.status(404).json({ error: 'Instagram account not found in current session.' });
    return;
  }
  setActiveWebhookAccount(result.activeAccount);
  if (result.accounts.length === 0) {
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  }
  res.json({
    account: result.activeAccount ? sanitizeAccountForClient(result.activeAccount) : null,
    accounts: result.accounts.map(sanitizeAccountForClient),
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteMetaSession(sid);
  setActiveWebhookAccount(null);
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

// -----------------------------------------------------------------------------
// 2. Instagram Media Endpoint (Reels & Posts for per-post rule binding)
// -----------------------------------------------------------------------------

app.get('/api/instagram/media', async (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  if (!active) {
    res.status(401).json({ error: 'Connect your Instagram Professional account first.' });
    return;
  }

  try {
    const params = new URLSearchParams({
      fields:
        'id,caption,media_type,media_product_type,thumbnail_url,media_url,permalink,timestamp,comments_count,like_count',
      limit: '30',
      access_token: active.pageAccessToken,
    });
    const mediaUrl =
      active.provider === 'instagram'
        ? `${IG_GRAPH_BASE}/me/media?${params.toString()}`
        : `${FB_GRAPH_BASE}/${encodeURIComponent(active.igAccountId)}/media?${params.toString()}`;

    const mediaResp = await fetchMetaJson<{
      data?: Array<{
        id: string;
        caption?: string;
        media_type?: string;
        media_product_type?: string;
        thumbnail_url?: string;
        media_url?: string;
        permalink?: string;
        timestamp?: string;
        comments_count?: number;
        like_count?: number;
      }>;
    }>(mediaUrl);

    const items = (mediaResp.data || []).map((item) => {
      const normalizedType =
        item.media_product_type === 'REELS'
          ? 'REELS'
          : item.media_type === 'VIDEO' ||
              item.media_type === 'IMAGE' ||
              item.media_type === 'CAROUSEL_ALBUM'
            ? item.media_type
            : 'IMAGE';
      return {
        id: item.id,
        caption: (item.caption || '').slice(0, 300),
        mediaType: normalizedType,
        thumbnailUrl: item.thumbnail_url || (normalizedType === 'IMAGE' ? item.media_url || '' : ''),
        permalink: item.permalink || '',
        timestamp: item.timestamp || '',
        commentsCount: typeof item.comments_count === 'number' ? item.comments_count : 0,
        likeCount: typeof item.like_count === 'number' ? item.like_count : 0,
      };
    });

    res.json({ items });
  } catch (err) {
    console.error('Failed to fetch Instagram media:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to fetch Reels and posts from Instagram.',
    });
  }
});

app.post('/api/instagram/media/:mediaId/comments', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  if (!active) {
    res.status(401).json({ error: 'Connect your Instagram Professional account first.' });
    return;
  }

  const mediaId = String(req.params['mediaId'] || '').trim();
  if (!isNumericGraphId(mediaId)) {
    res.status(400).json({ error: 'Invalid Instagram Media ID format.' });
    return;
  }

  const rawComments = Array.isArray(req.body?.comments) ? req.body.comments : [];
  const comments = rawComments
    .map((c: unknown) => (typeof c === 'string' ? c.trim() : ''))
    .filter((c: string) => c.length > 0)
    .slice(0, 5)
    .map((c: string) => c.slice(0, 2200));

  if (comments.length === 0) {
    res.status(400).json({ error: 'Enter at least one comment message to post.' });
    return;
  }

  const rawDelay = Number(req.body?.delaySeconds);
  const delaySeconds = Number.isFinite(rawDelay)
    ? Math.max(0, Math.min(60, Math.round(rawDelay)))
    : 8;

  const base = active.provider === 'instagram' ? IG_GRAPH_BASE : FB_GRAPH_BASE;
  const posted: Array<{ index: number; message: string; commentId: string }> = [];
  const failed: Array<{ index: number; message: string; error: string }> = [];

  for (let i = 0; i < comments.length; i += 1) {
    const message = comments[i];
    if (i > 0 && delaySeconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
    } else if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    try {
      const resp = await fetchMetaJson<{ id: string }>(
        `${base}/${encodeURIComponent(mediaId)}/comments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            message,
            access_token: active.pageAccessToken,
          }),
        },
      );
      posted.push({ index: i + 1, message, commentId: resp.id || '' });
    } catch (err) {
      failed.push({
        index: i + 1,
        message,
        error: err instanceof Error ? err.message : 'Instagram rejected this comment.',
      });
    }
  }

  if (posted.length === 0 && failed.length > 0) {
    res.status(400).json({
      error: failed[0].error,
      posted,
      failed,
    });
    return;
  }

  res.json({ posted, failed });
});

interface ScanSummary {
  paused: boolean;
  replyWindowHours: number;
  cutoffIso: string;
  scannedPosts: number;
  scannedComments: number;
  skippedOlderThanWindow: number;
  replied: number;
  scheduled: number;
  skippedOwn: number;
  skippedDisabled: number;
  skippedNoMatch: number;
  skippedDuplicate: number;
  failed: number;
  errors: string[];
}

function compareNewestFirst(
  a: { id: string; timestamp?: string },
  b: { id: string; timestamp?: string },
): number {
  const ta = a.timestamp ? Date.parse(a.timestamp) : Number.NaN;
  const tb = b.timestamp ? Date.parse(b.timestamp) : Number.NaN;
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb !== ta) {
    return tb - ta;
  }
  const idA = String(a.id || '');
  const idB = String(b.id || '');
  if (idA.length !== idB.length) return idB.length - idA.length;
  return idB.localeCompare(idA);
}

function isInstagramSpamOrRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('1772107') ||
    lower.includes('comment was not added') ||
    lower.includes('[code 4') ||
    lower.includes('[code 32') ||
    lower.includes('[code 613') ||
    lower.includes('rate limit') ||
    lower.includes('action blocked') ||
    lower.includes('try again later')
  );
}

async function scanInstagramCommentsAndReply(
  account: ConnectedInstagramAccount,
  options: { manual?: boolean; targetMediaId?: string } = {},
): Promise<ScanSummary> {
  const acctState = getAccountRuntime(account.igAccountId);
  const windowHours =
    typeof acctState.settings.replyWindowHours === 'number' &&
    Number.isFinite(acctState.settings.replyWindowHours)
      ? Math.max(0, Math.min(8760, Math.round(acctState.settings.replyWindowHours)))
      : 24;
  const cutoffMs =
    windowHours > 0
      ? Date.now() - windowHours * 60 * 60 * 1000
      : Date.now() - 365 * 24 * 60 * 60 * 1000;

  const summary: ScanSummary = {
    paused: false,
    replyWindowHours: windowHours,
    cutoffIso: new Date(cutoffMs).toISOString(),
    scannedPosts: 0,
    scannedComments: 0,
    skippedOlderThanWindow: 0,
    replied: 0,
    scheduled: 0,
    skippedOwn: 0,
    skippedDisabled: 0,
    skippedNoMatch: 0,
    skippedDuplicate: 0,
    failed: 0,
    errors: [],
  };

  // HARD STOP: When auto-reply is turned OFF for this account, do NOT fetch any comments or log "Paused" rows
  if (!acctState.settings.automationEnabled) {
    cancelAccountPendingActivity(account.igAccountId);
    summary.paused = true;
    return summary;
  }

  if (acctState.scanInProgress) {
    if (options.manual) {
      summary.errors.push('A comment scan is already running for this account — wait a few seconds and try again.');
    }
    return summary;
  }

  // Prevent background polling from overlapping while delayed replies are still queued for this account
  if (!options.manual && acctState.pendingScheduledReplies > 0) {
    return summary;
  }

  // Respect anti-spam cooldown during background polling; allow manual Check Comments to reset and test
  if (options.manual) {
    acctState.spamCooldownUntil = 0;
  } else if (Date.now() < acctState.spamCooldownUntil) {
    return summary;
  }

  const activeRunVersion = acctState.runVersion;
  const isStopped = (): boolean =>
    !acctState.settings.automationEnabled || acctState.runVersion !== activeRunVersion;

  acctState.scanInProgress = true;
  try {
    const base = account.provider === 'instagram' ? IG_GRAPH_BASE : FB_GRAPH_BASE;
    type MediaNode = {
      id: string;
      caption?: string;
      media_type?: string;
      media_product_type?: string;
      comments_count?: number;
      timestamp?: string;
    };

    const lockedSelectedIds = getLockedSelectedMediaIds(acctState.rules).filter((id) =>
      isNumericGraphId(id),
    );
    const lockedToSelectedMediaOnly = lockedSelectedIds.length > 0;

    const fetchSingleMediaNode = async (id: string): Promise<MediaNode> => {
      try {
        const singleParams = new URLSearchParams({
          fields: 'id,caption,media_type,media_product_type,comments_count,timestamp',
          access_token: account.pageAccessToken,
        });
        const singleNode = await fetchMetaJson<MediaNode>(
          `${base}/${encodeURIComponent(id)}?${singleParams.toString()}`,
        );
        return singleNode?.id ? singleNode : { id };
      } catch {
        return { id };
      }
    };

    let mediaList: MediaNode[] = [];
    const targetMediaId = options.targetMediaId?.trim() || '';
    if (targetMediaId && isNumericGraphId(targetMediaId)) {
      if (lockedToSelectedMediaOnly && !lockedSelectedIds.includes(targetMediaId)) {
        summary.errors.push(
          `Auto-reply is locked to your selected Reel/Post (ID: ${lockedSelectedIds.join(', ')}). Select this post first if you want replies here.`,
        );
        return summary;
      }
      mediaList = [await fetchSingleMediaNode(targetMediaId)];
    } else if (lockedToSelectedMediaOnly) {
      // Strictly scan ONLY the selected Reel(s)/Post(s) directly — never touch unselected episodes
      mediaList = await Promise.all(lockedSelectedIds.map((id) => fetchSingleMediaNode(id)));
    } else {
      const mediaParams = new URLSearchParams({
        fields: 'id,caption,media_type,media_product_type,comments_count,timestamp',
        limit: '25',
        access_token: account.pageAccessToken,
      });
      const mediaUrl =
        account.provider === 'instagram'
          ? `${IG_GRAPH_BASE}/me/media?${mediaParams.toString()}`
          : `${FB_GRAPH_BASE}/${encodeURIComponent(account.igAccountId)}/media?${mediaParams.toString()}`;

      const mediaResp = await fetchMetaJson<{
        data?: MediaNode[];
      }>(mediaUrl);

      // Do NOT drop posts where comments_count === 0; Meta often returns 0 on Reels/Collab/Trial posts that still have comments
      mediaList = mediaResp.data || [];
    }

    if (isStopped()) {
      summary.paused = true;
      return summary;
    }

    // Sort media deterministically newest-to-oldest
    mediaList.sort(compareNewestFirst);
    summary.scannedPosts = mediaList.length;

    // Scale total pass cap gently for multi-Reel setups and reserve fair quota per selected Reel
    // so a busy Reel #1 can never starve Reel #2 on the same scan pass.
    const MAX_REPLIES_PER_SCAN =
      mediaList.length > 1 ? Math.min(10, Math.max(6, mediaList.length * 3)) : 5;
    const perMediaReplyCap =
      mediaList.length > 1
        ? Math.max(2, Math.floor(MAX_REPLIES_PER_SCAN / mediaList.length))
        : MAX_REPLIES_PER_SCAN;
    let spamBlockHitThisPass = false;
    let hourlyCapNotedThisPass = false;

    type GraphReplyNode = {
      id?: string;
      text?: string;
      username?: string;
      from?: { id?: string; username?: string };
    };

    type GraphCommentNode = {
      id: string;
      text?: string;
      username?: string;
      timestamp?: string;
      from?: { id?: string; username?: string };
      replies?: {
        data?: GraphReplyNode[];
      };
    };

    const normalizeReplyBody = (text: string): string =>
      text
        .toLowerCase()
        .replace(/@[a-z0-9._]+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

    const hasOwnAccountReply = (replies: GraphReplyNode[] | undefined): boolean => {
      if (!Array.isArray(replies) || replies.length === 0) return false;
      const ownId = account.igAccountId.trim();
      const ownUser = account.username.trim().toLowerCase().replace(/^@/, '');
      return replies.some((rep) => {
        const repFromId = String(rep.from?.id || '').trim();
        if (ownId && repFromId && repFromId === ownId) return true;
        const repUser = String(rep.username || rep.from?.username || '')
          .trim()
          .toLowerCase()
          .replace(/^@/, '');
        if (ownUser && repUser && repUser === ownUser) return true;
        return false;
      });
    };

    const hasMatchingReplyText = (
      replies: GraphReplyNode[] | undefined,
      targetReply: string,
    ): boolean => {
      if (!Array.isArray(replies) || replies.length === 0) return false;
      const targetExact = targetReply.trim().toLowerCase().replace(/\s+/g, ' ');
      const targetCore = normalizeReplyBody(targetReply);
      const targetProbe = targetCore.slice(0, 48);

      return replies.some((rep) => {
        const raw = String(rep.text || '').trim();
        if (!raw) return false;
        const repExact = raw.toLowerCase().replace(/\s+/g, ' ');
        if (repExact === targetExact) return true;
        const repCore = normalizeReplyBody(raw);
        if (!repCore || !targetCore) return false;
        if (repCore === targetCore) return true;
        if (targetProbe.length >= 20 && repCore.includes(targetProbe)) return true;
        if (repCore.length >= 20 && targetCore.includes(repCore)) return true;
        return false;
      });
    };

    const fetchCommentRepliesLive = async (commentId: string): Promise<GraphReplyNode[]> => {
      try {
        const rParams = new URLSearchParams({
          fields: 'id,text,username,from{id,username}',
          limit: '50',
          access_token: account.pageAccessToken,
        });
        const rResp = await fetchMetaJson<{ data?: GraphReplyNode[] }>(
          `${base}/${encodeURIComponent(commentId)}/replies?${rParams.toString()}`,
        );
        return rResp.data || [];
      } catch {
        try {
          const fallbackParams = new URLSearchParams({
            fields: 'id,text',
            limit: '50',
            access_token: account.pageAccessToken,
          });
          const rResp = await fetchMetaJson<{ data?: GraphReplyNode[] }>(
            `${base}/${encodeURIComponent(commentId)}/replies?${fallbackParams.toString()}`,
          );
          return rResp.data || [];
        } catch {
          return [];
        }
      }
    };

    for (const media of mediaList) {
      if (isStopped()) {
        summary.paused = true;
        break;
      }

      let repliesHandledForThisMedia = 0;
      let comments: GraphCommentNode[] = [];
      let inlineRepliesLoaded = false;
      let nextUrl: string | undefined;
      try {
        const cParams = new URLSearchParams({
          fields: 'id,text,username,timestamp,from{id,username},replies{id,text,username,from{id,username}}',
          limit: '50',
          access_token: account.pageAccessToken,
        });
        const cResp = await fetchMetaJson<{
          data?: GraphCommentNode[];
          paging?: { next?: string };
        }>(`${base}/${encodeURIComponent(media.id)}/comments?${cParams.toString()}`);
        comments = cResp.data || [];
        nextUrl = cResp.paging?.next;
        inlineRepliesLoaded = true;
      } catch {
        try {
          const tier2Params = new URLSearchParams({
            fields: 'id,text,username,timestamp,replies{id,text,username}',
            limit: '50',
            access_token: account.pageAccessToken,
          });
          const cResp = await fetchMetaJson<{
            data?: GraphCommentNode[];
            paging?: { next?: string };
          }>(`${base}/${encodeURIComponent(media.id)}/comments?${tier2Params.toString()}`);
          comments = cResp.data || [];
          nextUrl = cResp.paging?.next;
          inlineRepliesLoaded = true;
        } catch {
          try {
            const tier3Params = new URLSearchParams({
              fields: 'id,text,username,timestamp',
              limit: '50',
              access_token: account.pageAccessToken,
            });
            const cResp = await fetchMetaJson<{
              data?: GraphCommentNode[];
              paging?: { next?: string };
            }>(`${base}/${encodeURIComponent(media.id)}/comments?${tier3Params.toString()}`);
            comments = cResp.data || [];
            nextUrl = cResp.paging?.next;
            inlineRepliesLoaded = false;
          } catch (err) {
            summary.errors.push(
              err instanceof Error ? err.message : `Unable to read comments for post ${media.id}`,
            );
            continue;
          }
        }
      }

      // Fallback: if /{media.id}/comments returned empty, try nested comments field expansion on the media node
      if (comments.length === 0 && !isStopped()) {
        try {
          const nestedParams = new URLSearchParams({
            fields: 'comments.limit(50){id,text,username,timestamp,replies{id,text,username}}',
            access_token: account.pageAccessToken,
          });
          const nestedResp = await fetchMetaJson<{
            comments?: { data?: GraphCommentNode[]; paging?: { next?: string } };
          }>(`${base}/${encodeURIComponent(media.id)}?${nestedParams.toString()}`);
          if (Array.isArray(nestedResp.comments?.data) && nestedResp.comments.data.length > 0) {
            comments = nestedResp.comments.data;
            nextUrl = nestedResp.comments.paging?.next;
            inlineRepliesLoaded = true;
          }
        } catch {
          // Non-fatal fallback
        }
      }

      // Fetch up to 2 additional pages (up to 150 comments per post), stopping early if paused or if all page comments are older than the window
      let pageCount = 1;
      while (nextUrl && pageCount < 3 && !isStopped()) {
        try {
          const pageResp = await fetchMetaJson<{
            data?: GraphCommentNode[];
            paging?: { next?: string };
          }>(nextUrl);
          if (Array.isArray(pageResp.data) && pageResp.data.length > 0) {
            comments.push(...pageResp.data);
          }
          nextUrl = pageResp.paging?.next;
          pageCount += 1;
        } catch {
          break;
        }
      }

      if (isStopped()) {
        summary.paused = true;
        break;
      }

      // Deduplicate by comment.id (prevents Graph pagination overlap loops) and sort STRICTLY newest-to-oldest
      const uniqueCommentsMap = new Map<string, GraphCommentNode>();
      for (const c of comments) {
        const cid = String(c?.id || '').trim();
        if (cid && !uniqueCommentsMap.has(cid)) {
          uniqueCommentsMap.set(cid, c);
        }
      }
      const orderedComments = Array.from(uniqueCommentsMap.values()).sort(compareNewestFirst);

      const normalizedMediaType: IncomingCommentEvent['mediaType'] =
        media.media_product_type === 'REELS'
          ? 'REELS'
          : media.media_type === 'VIDEO' ||
              media.media_type === 'IMAGE' ||
              media.media_type === 'CAROUSEL_ALBUM'
            ? media.media_type
            : 'IMAGE';

      for (const comment of orderedComments) {
        if (isStopped()) {
          summary.paused = true;
          break;
        }

        const commentId = String(comment.id || '').trim();
        const commentText = String(comment.text || '').trim();
        if (!commentId || !commentText) continue;

        if (comment.timestamp) {
          const parsedTs = Date.parse(comment.timestamp);
          if (!Number.isNaN(parsedTs) && parsedTs < cutoffMs) {
            summary.skippedOlderThanWindow += 1;
            continue;
          }
        }

        summary.scannedComments += 1;

        const commenterUsername = String(
          comment.username || comment.from?.username || 'instagram_user',
        ).trim();
        const commenterId = String(comment.from?.id || '').trim();
        const userMediaKey = `${media.id}:${commenterUsername.toLowerCase()}`;

        const incomingEvent: IncomingCommentEvent = {
          commentId,
          mediaId: media.id,
          mediaType: normalizedMediaType,
          mediaCaption: (media.caption || '').slice(0, 300),
          commenterId,
          commenterUsername,
          commentText,
        };

        const decision = evaluateCommentAutomation({
          event: incomingEvent,
          settings: acctState.settings,
          rules: acctState.rules,
          processedCommentIds: acctState.processedCommentIds,
          processedUserMediaKeys: acctState.processedUserMediaKeys,
        });

        if (!decision.shouldReply) {
          if (decision.status === 'skipped_disabled') {
            // Never log "Paused" rows — immediately halt
            summary.paused = true;
            break;
          }
          if (decision.status === 'skipped_own') summary.skippedOwn += 1;
          else if (decision.status === 'skipped_duplicate') summary.skippedDuplicate += 1;
          else summary.skippedNoMatch += 1;

          if (
            decision.status !== 'skipped_duplicate' &&
            !acctState.seenSkippedCommentIds.has(commentId)
          ) {
            recordAccountSeenSkippedComment(account.igAccountId, commentId);
            enqueueWebhookLog({
              id: `scan_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
              igAccountId: account.igAccountId,
              igUsername: account.username,
              commentId: incomingEvent.commentId,
              mediaId: incomingEvent.mediaId,
              mediaType: incomingEvent.mediaType,
              mediaCaption: incomingEvent.mediaCaption,
              commenterUsername: incomingEvent.commenterUsername,
              commentText: incomingEvent.commentText.slice(0, 2200),
              matchedRuleId: decision.matchedRuleId,
              matchedRuleName: decision.matchedRuleName,
              matchedKeyword: decision.matchedKeyword,
              replyText: '',
              replyId: '',
              status: decision.status,
              source: 'webhook',
              errorMessage: decision.reason.slice(0, 500),
              createdAtIso: new Date().toISOString(),
            });
          }
          continue;
        }

        // Only reply if this comment does NOT already have a reply from our account or matching reply text
        const existingReplies =
          inlineRepliesLoaded && Array.isArray(comment.replies?.data)
            ? comment.replies.data
            : await fetchCommentRepliesLive(commentId);

        if (isStopped()) {
          summary.paused = true;
          break;
        }

        const replyDedupKey = buildReplyDedupKey(commentId, decision.replyText);

        // Skip comments that recently failed until their backoff expires (prevents infinite 1772107 retry loops)
        const failedUntil = acctState.failedCommentCooldownUntil.get(replyDedupKey) || 0;
        if (!options.manual && failedUntil > Date.now()) {
          continue;
        }

        if (
          hasMatchingReplyText(existingReplies, decision.replyText) ||
          (acctState.settings.preventDuplicates && hasOwnAccountReply(existingReplies))
        ) {
          recordAccountProcessedComment(account.igAccountId, commentId, userMediaKey);
          recordAccountProcessedComment(account.igAccountId, replyDedupKey, userMediaKey);
          summary.skippedDuplicate += 1;
          continue;
        }

        // Stop sending immediately if Instagram triggered an anti-spam/rate-limit block during this pass
        if (spamBlockHitThisPass) {
          continue;
        }

        // Enforce per-account hourly reply safety cap
        const hourlyCheck = canAccountSendHourlyReply(account.igAccountId);
        if (!hourlyCheck.allowed) {
          if (options.manual && !hourlyCapNotedThisPass) {
            hourlyCapNotedThisPass = true;
            summary.errors.push(
              `Hourly safety limit reached (${hourlyCheck.sentLastHour}/${hourlyCheck.limit} replies this hour for @${account.username}). Increase the hourly limit in Home > Settings or wait until older replies roll off.`,
            );
          }
          continue;
        }

        // Respect fair per-Reel cap and overall pass cap so multiple selected Reels ALL receive replies every cycle
        if (
          repliesHandledForThisMedia >= perMediaReplyCap ||
          summary.replied + summary.scheduled >= MAX_REPLIES_PER_SCAN
        ) {
          continue;
        }

        repliesHandledForThisMedia += 1;
        // Claim both commentId (if preventDuplicates) and replyDedupKey before sending so concurrent passes cannot loop
        if (acctState.settings.preventDuplicates) {
          recordAccountProcessedComment(account.igAccountId, commentId, userMediaKey, false);
        }
        recordAccountProcessedComment(account.igAccountId, replyDedupKey, userMediaKey, false);

        const releaseLocks = () => {
          acctState.processedCommentIds.delete(replyDedupKey);
          if (acctState.settings.preventDuplicates) {
            acctState.processedCommentIds.delete(commentId);
          }
        };

        const configuredDelaySec = Math.max(
          0,
          Math.min(300, acctState.settings.replyDelaySeconds || 0),
        );

        const executeScannedReply = async () => {
          try {
            // Re-verify live automation state, runVersion, and Selected-Post-Only lock right before sending
            if (isStopped()) {
              releaseLocks();
              return { ok: true as const, skippedAlreadyReplied: true };
            }
            const currentLockedIds = getLockedSelectedMediaIds(acctState.rules);
            if (
              currentLockedIds.length > 0 &&
              !currentLockedIds.includes(incomingEvent.mediaId.trim())
            ) {
              releaseLocks();
              return { ok: true as const, skippedAlreadyReplied: true };
            }
            // If an earlier reply in this batch hit Instagram's anti-spam cooldown, cancel remaining queued sends
            if (Date.now() < acctState.spamCooldownUntil) {
              releaseLocks();
              return { ok: true as const, skippedAlreadyReplied: true };
            }
            // Re-check per-account hourly cap right before sending
            if (!canAccountSendHourlyReply(account.igAccountId).allowed) {
              releaseLocks();
              return { ok: true as const, skippedAlreadyReplied: true };
            }
            // Re-verify right before sending when delayed, in case the reply was posted during the wait
            if (configuredDelaySec > 0) {
              const latestReplies = await fetchCommentRepliesLive(commentId);
              if (isStopped()) {
                releaseLocks();
                return { ok: true as const, skippedAlreadyReplied: true };
              }
              if (
                hasMatchingReplyText(latestReplies, decision.replyText) ||
                (acctState.settings.preventDuplicates && hasOwnAccountReply(latestReplies))
              ) {
                recordAccountProcessedComment(account.igAccountId, commentId, userMediaKey);
                recordAccountProcessedComment(account.igAccountId, replyDedupKey, userMediaKey);
                return { ok: true as const, skippedAlreadyReplied: true };
              }
            }
            const replyResp = await sendInstagramCommentReply(
              commentId,
              decision.replyText,
              account.pageAccessToken,
              account.provider,
            );
            recordAccountReplySent(account.igAccountId);
            acctState.failedCommentCooldownUntil.delete(replyDedupKey);
            recordAccountProcessedComment(account.igAccountId, commentId, userMediaKey);
            recordAccountProcessedComment(account.igAccountId, replyDedupKey, userMediaKey);
            if (replyResp.id) {
              recordAccountProcessedComment(account.igAccountId, replyResp.id, '');
            }
            enqueueWebhookLog({
              id: `scan_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
              igAccountId: account.igAccountId,
              igUsername: account.username,
              commentId: incomingEvent.commentId,
              mediaId: incomingEvent.mediaId,
              mediaType: incomingEvent.mediaType,
              mediaCaption: incomingEvent.mediaCaption,
              commenterUsername: incomingEvent.commenterUsername,
              commentText: incomingEvent.commentText.slice(0, 2200),
              matchedRuleId: decision.matchedRuleId,
              matchedRuleName: decision.matchedRuleName,
              matchedKeyword: decision.matchedKeyword,
              replyText: decision.replyText,
              replyId: replyResp.id || '',
              status: 'replied',
              source: 'webhook',
              errorMessage: '',
              createdAtIso: new Date().toISOString(),
            });
            return { ok: true as const };
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Instagram reply API failed';
            // Release dedup lock, but enforce a 15-minute per-comment backoff so the 15s poller does not spam-retry
            releaseLocks();
            if (acctState.failedCommentCooldownUntil.size >= 2000) {
              acctState.failedCommentCooldownUntil.clear();
            }
            acctState.failedCommentCooldownUntil.set(
              replyDedupKey,
              Date.now() + 15 * 60 * 1000,
            );
            if (isInstagramSpamOrRateLimitError(errMsg)) {
              spamBlockHitThisPass = true;
              // Pause automated sending for 10 minutes on this account so Instagram's anti-spam filter cools down
              acctState.spamCooldownUntil = Date.now() + 10 * 60 * 1000;
            }
            enqueueWebhookLog({
              id: `scan_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
              igAccountId: account.igAccountId,
              igUsername: account.username,
              commentId: incomingEvent.commentId,
              mediaId: incomingEvent.mediaId,
              mediaType: incomingEvent.mediaType,
              mediaCaption: incomingEvent.mediaCaption,
              commenterUsername: incomingEvent.commenterUsername,
              commentText: incomingEvent.commentText.slice(0, 2200),
              matchedRuleId: decision.matchedRuleId,
              matchedRuleName: decision.matchedRuleName,
              matchedKeyword: decision.matchedKeyword,
              replyText: decision.replyText,
              replyId: '',
              status: 'failed',
              source: 'webhook',
              errorMessage: errMsg.slice(0, 500),
              createdAtIso: new Date().toISOString(),
            });
            return { ok: false as const, error: errMsg };
          }
        };

        if (configuredDelaySec > 0) {
          summary.scheduled += 1;
          acctState.pendingScheduledReplies += 1;
          // Preserve strict newest-to-oldest delivery order with deterministic step spacing
          const waitMs = summary.scheduled * configuredDelaySec * 1000;
          const timer = setTimeout(() => {
            unregisterAccountTimer(account.igAccountId, timer);
            void executeScannedReply().finally(() => {
              acctState.pendingScheduledReplies = Math.max(
                0,
                acctState.pendingScheduledReplies - 1,
              );
            });
          }, waitMs);
          registerAccountTimer(account.igAccountId, timer);
        } else {
          if (summary.replied > 0 || summary.failed > 0) {
            const safeGapMs = 4000;
            await new Promise((resolve) => setTimeout(resolve, safeGapMs));
            if (isStopped()) {
              releaseLocks();
              summary.paused = true;
              break;
            }
          }
          const result = await executeScannedReply();
          if (result.ok) {
            if (!('skippedAlreadyReplied' in result && result.skippedAlreadyReplied)) {
              summary.replied += 1;
            }
          } else {
            summary.failed += 1;
            summary.errors.push(result.error);
          }
        }
      }
    }

    if (!summary.paused) {
      acctState.lastScanAtIso = new Date().toISOString();
    }
    return summary;
  } finally {
    acctState.scanInProgress = false;
  }
}

app.post('/api/instagram/scan-comments', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    automationRuntime.activeIgAccount;

  if (!active) {
    res.status(401).json({ error: 'Connect your Instagram Professional account first.' });
    return;
  }

  setActiveWebhookAccount(active);

  const rawMediaId = typeof req.body?.mediaId === 'string' ? req.body.mediaId.trim() : '';
  const targetMediaId = rawMediaId && isNumericGraphId(rawMediaId) ? rawMediaId : undefined;

  try {
    const summary = await scanInstagramCommentsAndReply(active, {
      manual: true,
      targetMediaId,
    });
    res.json(summary);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to scan Instagram comments.',
    });
  }
});

app.post('/api/instagram/reply-comment', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  if (!active) {
    res.status(401).json({ error: 'Connect your Instagram Professional account first.' });
    return;
  }

  const commentId = typeof req.body?.commentId === 'string' ? req.body.commentId.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 1000) : '';
  const mediaId = typeof req.body?.mediaId === 'string' ? req.body.mediaId.trim().slice(0, 128) : '';
  const commenterUsername =
    typeof req.body?.commenterUsername === 'string'
      ? req.body.commenterUsername.trim().replace(/^@+/, '').slice(0, 100)
      : '';

  if (!isNumericGraphId(commentId)) {
    res.status(400).json({ error: 'Only real Instagram comments can be replied to directly.' });
    return;
  }
  if (!message) {
    res.status(400).json({ error: 'Enter a reply message before sending.' });
    return;
  }

  try {
    const replyResp = await sendInstagramCommentReply(
      commentId,
      message,
      active.pageAccessToken,
      active.provider,
    );
    const userMediaKey =
      mediaId && commenterUsername ? `${mediaId}:${commenterUsername.toLowerCase()}` : '';
    recordAccountProcessedComment(
      active.igAccountId,
      buildReplyDedupKey(commentId, message),
      userMediaKey,
    );
    if (replyResp.id) {
      recordAccountProcessedComment(active.igAccountId, replyResp.id, '');
    }
    recordAccountReplySent(active.igAccountId);

    res.json({
      ok: true,
      replyId: replyResp.id || '',
      igAccountId: active.igAccountId,
      igUsername: active.username,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Instagram rejected this manual reply.',
    });
  }
});

app.post('/api/instagram/diagnose-reply', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    automationRuntime.activeIgAccount;

  if (!active) {
    res.status(401).json({ error: 'Connect your Instagram Professional account first.' });
    return;
  }

  const testMessage =
    typeof req.body?.message === 'string' && req.body.message.trim()
      ? req.body.message.trim().slice(0, 500)
      : 'Thanks so much for watching!';

  const base = active.provider === 'instagram' ? IG_GRAPH_BASE : FB_GRAPH_BASE;

  // 1. Inspect granted permissions via debug_token (or /me/permissions fallback)
  let grantedScopes: string[] = [];
  let tokenType: string = active.provider;
  const appId = cleanSecretEnv('META_APP_ID');
  const appSecret = cleanSecretEnv('META_APP_SECRET');

  if (active.provider !== 'instagram' && appId && appSecret) {
    try {
      const dbgParams = new URLSearchParams({
        input_token: active.pageAccessToken,
        access_token: `${appId}|${appSecret}`,
      });
      const dbgResp = await fetchMetaJson<{
        data?: { scopes?: string[]; type?: string; is_valid?: boolean };
      }>(`${FB_GRAPH_BASE}/debug_token?${dbgParams.toString()}`);
      if (Array.isArray(dbgResp.data?.scopes)) {
        grantedScopes = dbgResp.data.scopes;
      }
      if (dbgResp.data?.type) {
        tokenType = `${active.provider} (${dbgResp.data.type})`;
      }
    } catch {
      // Fall back to /me/permissions below
    }
  }

  if (grantedScopes.length === 0 && active.provider !== 'instagram') {
    try {
      const pParams = new URLSearchParams({ access_token: active.pageAccessToken });
      const pResp = await fetchMetaJson<{
        data?: Array<{ permission?: string; status?: string }>;
      }>(`${FB_GRAPH_BASE}/me/permissions?${pParams.toString()}`);
      grantedScopes = (pResp.data || [])
        .filter((p) => p.status === 'granted' && p.permission)
        .map((p) => p.permission as string);
    } catch {
      // Non-fatal
    }
  }

  // 2. Find 1 recent comment to test against
  try {
    const mediaParams = new URLSearchParams({
      fields: 'id,media_type,comments_count',
      limit: '10',
      access_token: active.pageAccessToken,
    });
    const mediaUrl =
      active.provider === 'instagram'
        ? `${IG_GRAPH_BASE}/me/media?${mediaParams.toString()}`
        : `${FB_GRAPH_BASE}/${encodeURIComponent(active.igAccountId)}/media?${mediaParams.toString()}`;
    const mediaResp = await fetchMetaJson<{
      data?: Array<{ id: string; comments_count?: number }>;
    }>(mediaUrl);

    let targetComment: { id: string; username: string; text: string; mediaId: string } | null = null;
    for (const m of mediaResp.data || []) {
      try {
        const cParams = new URLSearchParams({
          fields: 'id,text,username',
          limit: '10',
          access_token: active.pageAccessToken,
        });
        const cResp = await fetchMetaJson<{
          data?: Array<{ id: string; text?: string; username?: string }>;
        }>(`${base}/${encodeURIComponent(m.id)}/comments?${cParams.toString()}`);
        const first = (cResp.data || []).find((c) => c.id);
        if (first) {
          targetComment = {
            id: first.id,
            username: first.username || 'instagram_user',
            text: (first.text || '').slice(0, 120),
            mediaId: m.id,
          };
          break;
        }
      } catch {
        continue;
      }
    }

    if (!targetComment) {
      res.json({
        ok: false,
        provider: tokenType,
        grantedScopes,
        targetComment: null,
        message: testMessage,
        error: 'No comments found on your 10 most recent posts to run a test reply.',
      });
      return;
    }

    // 3. Send 1 test reply and return exact Meta outcome
    try {
      const replyResp = await sendInstagramCommentReply(
        targetComment.id,
        testMessage,
        active.pageAccessToken,
        active.provider,
      );
      res.json({
        ok: true,
        provider: tokenType,
        grantedScopes,
        targetComment,
        message: testMessage,
        replyId: replyResp.id || '',
      });
    } catch (replyErr) {
      res.json({
        ok: false,
        provider: tokenType,
        grantedScopes,
        targetComment,
        message: testMessage,
        error: replyErr instanceof Error ? replyErr.message : 'Instagram rejected the test reply.',
      });
    }
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to run reply diagnostic.',
    });
  }
});

// -----------------------------------------------------------------------------
// 3. Automation Engine Sync & Rule Simulator Routes
// -----------------------------------------------------------------------------

app.post('/api/automation/sync', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const rawSettings = req.body?.settings as Partial<EngineSettings> | undefined;
  const rawRules = Array.isArray(req.body?.rules) ? (req.body.rules as EngineRule[]) : [];
  const recentCommentIds = Array.isArray(req.body?.recentCommentIds)
    ? (req.body.recentCommentIds as string[])
    : [];
  const recentUserMediaKeys = Array.isArray(req.body?.recentUserMediaKeys)
    ? (req.body.recentUserMediaKeys as string[])
    : [];
  const recentSeenCommentIds = Array.isArray(req.body?.recentSeenCommentIds)
    ? (req.body.recentSeenCommentIds as string[])
    : [];

  if (!rawSettings || typeof rawSettings !== 'object') {
    res.status(400).json({ error: 'Missing settings payload.' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const activeSessionAccount =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  const targetAccountId =
    (typeof rawSettings.igAccountId === 'string' && rawSettings.igAccountId.trim()) ||
    activeSessionAccount?.igAccountId ||
    automationRuntime.activeIgAccount?.igAccountId ||
    'default';

  // Never report an enabled sync unless this server can actually access the
  // selected Instagram account's token. Otherwise the UI can show ON while
  // the background worker has no account with which it can reply.
  const connectedTargetAccount =
    targetAccountId !== 'default'
      ? findConnectedMetaAccountById(targetAccountId)
      : activeSessionAccount || automationRuntime.activeIgAccount;
  if (rawSettings.automationEnabled === true && !connectedTargetAccount?.pageAccessToken) {
    res.status(409).json({
      error: 'Instagram is not connected to the automation service for this account. Reconnect the Instagram Professional account, then enable Auto-Reply again.',
    });
    return;
  }
  if (connectedTargetAccount) {
    setActiveWebhookAccount(connectedTargetAccount);
  }

  const blockedKeywords = Array.isArray(rawSettings.blockedKeywords)
    ? rawSettings.blockedKeywords
        .map((k) => String(k || '').trim().slice(0, 80))
        .filter((k) => k.length > 0)
        .slice(0, 25)
    : [];

  const maxRepliesPerHour =
    typeof rawSettings.maxRepliesPerHour === 'number' && Number.isFinite(rawSettings.maxRepliesPerHour)
      ? Math.max(0, Math.min(200, Math.round(rawSettings.maxRepliesPerHour)))
      : 40;

  const replyWindowHours =
    typeof rawSettings.replyWindowHours === 'number' && Number.isFinite(rawSettings.replyWindowHours)
      ? Math.max(0, Math.min(8760, Math.round(rawSettings.replyWindowHours)))
      : 24;

  const updatedState = syncAccountAutomationConfig(targetAccountId, {
    settings: {
      automationEnabled: Boolean(rawSettings.automationEnabled),
      defaultMode:
        rawSettings.defaultMode === 'all' ||
        rawSettings.defaultMode === 'keywords' ||
        rawSettings.defaultMode === 'off'
          ? rawSettings.defaultMode
          : 'keywords',
      defaultReplyTemplate:
        typeof rawSettings.defaultReplyTemplate === 'string'
          ? rawSettings.defaultReplyTemplate.slice(0, 1000)
          : '',
      preventDuplicates: Boolean(rawSettings.preventDuplicates),
      dedupePerUserPerPost: Boolean(rawSettings.dedupePerUserPerPost),
      replyDelaySeconds:
        typeof rawSettings.replyDelaySeconds === 'number'
          ? Math.max(0, Math.min(300, Math.round(rawSettings.replyDelaySeconds)))
          : 0,
      ignoreOwnComments: Boolean(rawSettings.ignoreOwnComments),
      replyWindowHours,
      maxRepliesPerHour,
      blockedKeywords,
      igAccountId: targetAccountId === 'default' ? '' : targetAccountId.slice(0, 128),
      igUsername:
        typeof rawSettings.igUsername === 'string'
          ? rawSettings.igUsername.slice(0, 100)
          : activeSessionAccount?.username || '',
    },
    rules: rawRules
      .filter((r) => r && typeof r.id === 'string' && typeof r.replyText === 'string')
      .map((r) => ({
        id: String(r.id).slice(0, 128),
        name: String(r.name || 'Untitled Rule').slice(0, 120),
        scope: r.scope === 'media' ? 'media' : 'global',
        mediaId: String(r.mediaId || '').slice(0, 128),
        mediaCaption: String(r.mediaCaption || '').slice(0, 300),
        mediaType:
          r.mediaType === 'REELS' ||
          r.mediaType === 'VIDEO' ||
          r.mediaType === 'IMAGE' ||
          r.mediaType === 'CAROUSEL_ALBUM'
            ? r.mediaType
            : 'ALL',
        triggerType: r.triggerType === 'all_comments' ? 'all_comments' : 'keywords',
        matchType:
          r.matchType === 'exact' || r.matchType === 'starts_with' ? r.matchType : 'contains',
        keywords: Array.isArray(r.keywords)
          ? r.keywords.slice(0, 25).map((k) => String(k).slice(0, 80))
          : [],
        replyText: String(r.replyText).slice(0, 1000),
        priority: typeof r.priority === 'number' ? Math.max(1, Math.min(100, r.priority)) : 10,
        enabled: Boolean(r.enabled),
      })),
    recentCommentIds,
    recentUserMediaKeys,
    recentSeenCommentIds,
  });

  res.json({
    synced: true,
    igAccountId: targetAccountId,
    activeRuleCount: updatedState.rules.filter((r) => r.enabled).length,
    dedupeCacheSize: updatedState.processedCommentIds.size,
    repliesLastHour: getAccountHourlyCount(targetAccountId),
    replyWindowHours: updatedState.settings.replyWindowHours ?? 24,
    pendingScheduledReplies: updatedState.pendingScheduledReplies,
  });
});

app.post('/api/automation/simulate', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const activeSessionAccount =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    null;

  const requestedAccountId =
    typeof req.body?.igAccountId === 'string' && req.body.igAccountId.trim()
      ? req.body.igAccountId.trim()
      : activeSessionAccount?.igAccountId || automationRuntime.activeIgAccount?.igAccountId || 'default';
  const acctState = getAccountRuntime(requestedAccountId);

  const commentText = typeof req.body?.commentText === 'string' ? req.body.commentText.slice(0, 2200) : '';
  const commenterUsername =
    typeof req.body?.commenterUsername === 'string' && req.body.commenterUsername.trim()
      ? req.body.commenterUsername.trim().replace(/^@+/, '').slice(0, 100)
      : 'viewer_handle';
  const commentId =
    typeof req.body?.commentId === 'string' && req.body.commentId.trim()
      ? req.body.commentId.trim().slice(0, 128)
      : `sim_${Date.now()}`;
  const mediaId = typeof req.body?.mediaId === 'string' ? req.body.mediaId.trim().slice(0, 128) : '';
  const mediaCaption =
    typeof req.body?.mediaCaption === 'string' ? req.body.mediaCaption.slice(0, 300) : '';
  const rawMediaType = req.body?.mediaType;
  const mediaType: IncomingCommentEvent['mediaType'] =
    rawMediaType === 'REELS' ||
    rawMediaType === 'VIDEO' ||
    rawMediaType === 'IMAGE' ||
    rawMediaType === 'CAROUSEL_ALBUM'
      ? rawMediaType
      : 'REELS';

  const event: IncomingCommentEvent = {
    commentId,
    mediaId,
    mediaType,
    mediaCaption,
    commenterId: '',
    commenterUsername,
    commentText,
  };

  const decision = evaluateCommentAutomation({
    event,
    settings: acctState.settings,
    rules: acctState.rules,
    processedCommentIds: acctState.processedCommentIds,
    processedUserMediaKeys: acctState.processedUserMediaKeys,
  });

  // Record comment ID in this account's deduplication set if simulated reply succeeded
  if (decision.shouldReply) {
    const userMediaKey = mediaId ? `${mediaId}:${commenterUsername.toLowerCase()}` : '';
    recordAccountProcessedComment(requestedAccountId, commentId, userMediaKey);
  }

  res.json({
    event,
    decision,
  });
});

// -----------------------------------------------------------------------------
// 4. Meta Instagram Webhooks (Verification + Real-Time Comment Auto-Reply)
// -----------------------------------------------------------------------------

app.get('/api/webhooks/instagram', (req, res) => {
  const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
  const token = typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
  const challenge = typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';
  const expectedToken = cleanSecretEnv('META_WEBHOOK_VERIFY_TOKEN');

  if (mode === 'subscribe' && expectedToken && timingSafeEqualString(token, expectedToken)) {
    res.status(200).type('text/plain').send(challenge);
    return;
  }
  res.status(403).send('Webhook verification failed');
});

app.post('/api/webhooks/instagram', (req: RawBodyRequest, res: Response) => {
  const appSecret = cleanSecretEnv('META_APP_SECRET');
  const signature =
    typeof req.headers['x-hub-signature-256'] === 'string'
      ? req.headers['x-hub-signature-256']
      : undefined;

  if (!verifyMetaWebhookSignature(req.rawBody, signature, appSecret)) {
    res.status(401).json({ error: 'Invalid webhook signature' });
    return;
  }

  const body = req.body as {
    object?: string;
    entry?: Array<{
      id?: string;
      changes?: Array<{
        field?: string;
        value?: {
          id?: string;
          text?: string;
          from?: { id?: string; username?: string };
          media?: { id?: string; media_product_type?: string };
          parent_id?: string;
        };
      }>;
    }>;
  };

  if (body?.object !== 'instagram' || !Array.isArray(body.entry)) {
    res.status(200).json({ received: true });
    return;
  }

  automationRuntime.totalWebhooksReceived += 1;
  automationRuntime.lastWebhookAtIso = new Date().toISOString();

  // Respond 200 immediately per Meta webhook SLA, then process comment events asynchronously
  res.status(200).json({ received: true });

  for (const entry of body.entry) {
    const entryAccountId = entry.id ? String(entry.id).trim() : '';
    const resolvedAccount =
      findConnectedMetaAccountById(entryAccountId) || automationRuntime.activeIgAccount;
    const targetAccountId = resolvedAccount?.igAccountId || entryAccountId;
    const targetUsername = resolvedAccount?.username || '';
    const acctState = getAccountRuntime(targetAccountId);

    // HARD STOP: When auto-reply is turned OFF for this account, completely ignore incoming webhook events (no processing, no "Paused" log rows)
    if (!acctState.settings.automationEnabled) {
      continue;
    }

    const activeRunVersion = acctState.runVersion;

    for (const change of entry.changes || []) {
      if (!acctState.settings.automationEnabled || acctState.runVersion !== activeRunVersion) {
        break;
      }
      if (change.field !== 'comments' || !change.value) continue;
      const val = change.value;
      const commentId = String(val.id || '').trim();
      const commentText = String(val.text || '').trim();
      if (!commentId || !commentText) continue;

      // Skip nested replies to avoid infinite reply loops
      if (val.parent_id) continue;

      const rawMediaProduct = val.media?.media_product_type;
      const mediaType: IncomingCommentEvent['mediaType'] =
        rawMediaProduct === 'REELS'
          ? 'REELS'
          : rawMediaProduct === 'FEED'
            ? 'IMAGE'
            : 'UNKNOWN';

      const incomingEvent: IncomingCommentEvent = {
        commentId,
        mediaId: String(val.media?.id || '').trim(),
        mediaType,
        mediaCaption: '',
        commenterId: String(val.from?.id || '').trim(),
        commenterUsername: String(val.from?.username || 'instagram_user').trim(),
        commentText,
      };

      const decision = evaluateCommentAutomation({
        event: incomingEvent,
        settings: acctState.settings,
        rules: acctState.rules,
        processedCommentIds: acctState.processedCommentIds,
        processedUserMediaKeys: acctState.processedUserMediaKeys,
      });

      const userMediaKey = incomingEvent.mediaId
        ? `${incomingEvent.mediaId}:${incomingEvent.commenterUsername.toLowerCase()}`
        : '';

      if (!decision.shouldReply) {
        if (decision.status === 'skipped_disabled') {
          continue;
        }
        if (
          decision.status !== 'skipped_duplicate' &&
          !acctState.seenSkippedCommentIds.has(commentId)
        ) {
          recordAccountSeenSkippedComment(targetAccountId, commentId);
          enqueueWebhookLog({
            id: `wh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            igAccountId: targetAccountId,
            igUsername: targetUsername || acctState.settings.igUsername || '',
            commentId: incomingEvent.commentId,
            mediaId: incomingEvent.mediaId,
            mediaType: incomingEvent.mediaType,
            mediaCaption: incomingEvent.mediaCaption,
            commenterUsername: incomingEvent.commenterUsername,
            commentText: incomingEvent.commentText.slice(0, 2200),
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            matchedKeyword: decision.matchedKeyword,
            replyText: '',
            replyId: '',
            status: decision.status,
            source: 'webhook',
            errorMessage: decision.reason.slice(0, 500),
            createdAtIso: new Date().toISOString(),
          });
        }
        continue;
      }

      // Enforce per-account hourly reply safety cap on live webhooks
      const hourlyCheck = canAccountSendHourlyReply(targetAccountId);
      if (!hourlyCheck.allowed) {
        if (!acctState.seenSkippedCommentIds.has(commentId)) {
          recordAccountSeenSkippedComment(targetAccountId, commentId);
          enqueueWebhookLog({
            id: `wh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            igAccountId: targetAccountId,
            igUsername: targetUsername || acctState.settings.igUsername || '',
            commentId: incomingEvent.commentId,
            mediaId: incomingEvent.mediaId,
            mediaType: incomingEvent.mediaType,
            mediaCaption: incomingEvent.mediaCaption,
            commenterUsername: incomingEvent.commenterUsername,
            commentText: incomingEvent.commentText.slice(0, 2200),
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            matchedKeyword: decision.matchedKeyword,
            replyText: '',
            replyId: '',
            status: 'skipped_no_match',
            source: 'webhook',
            errorMessage: `Hourly safety cap reached (${hourlyCheck.sentLastHour}/${hourlyCheck.limit} replies this hour).`,
            createdAtIso: new Date().toISOString(),
          });
        }
        continue;
      }

      // Immediately claim commentId in this account's deduplication cache before async send
      const replyDedupKey = buildReplyDedupKey(incomingEvent.commentId, decision.replyText);
      if (acctState.settings.preventDuplicates) {
        recordAccountProcessedComment(targetAccountId, incomingEvent.commentId, userMediaKey, false);
      }
      recordAccountProcessedComment(targetAccountId, replyDedupKey, userMediaKey, false);

      const releaseWebhookLocks = () => {
        acctState.processedCommentIds.delete(replyDedupKey);
        if (acctState.settings.preventDuplicates) {
          acctState.processedCommentIds.delete(incomingEvent.commentId);
        }
      };

      const delayMs = Math.max(0, Math.min(300, acctState.settings.replyDelaySeconds)) * 1000;
      const executeSend = async () => {
        const account =
          findConnectedMetaAccountById(entryAccountId) || resolvedAccount || automationRuntime.activeIgAccount;
        if (!acctState.settings.automationEnabled || acctState.runVersion !== activeRunVersion) {
          releaseWebhookLocks();
          return;
        }
        if (!account?.pageAccessToken) {
          releaseWebhookLocks();
          enqueueWebhookLog({
            id: `wh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            igAccountId: targetAccountId,
            igUsername: targetUsername || acctState.settings.igUsername || '',
            commentId: incomingEvent.commentId,
            mediaId: incomingEvent.mediaId,
            mediaType: incomingEvent.mediaType,
            mediaCaption: incomingEvent.mediaCaption,
            commenterUsername: incomingEvent.commenterUsername,
            commentText: incomingEvent.commentText.slice(0, 2200),
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            matchedKeyword: decision.matchedKeyword,
            replyText: decision.replyText,
            replyId: '',
            status: 'failed',
            source: 'webhook',
            errorMessage: 'No active Meta OAuth token loaded on server for this account. Reconnect Instagram in Setup.',
            createdAtIso: new Date().toISOString(),
          });
          return;
        }

        // Re-verify hourly cap and Selected-Post-Only lock right before sending
        if (!canAccountSendHourlyReply(account.igAccountId).allowed) {
          releaseWebhookLocks();
          return;
        }
        const currentLockedIds = getLockedSelectedMediaIds(acctState.rules);
        if (
          currentLockedIds.length > 0 &&
          !currentLockedIds.includes(incomingEvent.mediaId.trim())
        ) {
          releaseWebhookLocks();
          return;
        }

        try {
          const replyResp = await sendInstagramCommentReply(
            incomingEvent.commentId,
            decision.replyText,
            account.pageAccessToken,
            account.provider,
          );
          recordAccountReplySent(account.igAccountId);
          recordAccountProcessedComment(account.igAccountId, incomingEvent.commentId, userMediaKey);
          recordAccountProcessedComment(account.igAccountId, replyDedupKey, userMediaKey);
          if (replyResp.id) {
            recordAccountProcessedComment(account.igAccountId, replyResp.id, '');
          }
          enqueueWebhookLog({
            id: `wh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            igAccountId: account.igAccountId,
            igUsername: account.username,
            commentId: incomingEvent.commentId,
            mediaId: incomingEvent.mediaId,
            mediaType: incomingEvent.mediaType,
            mediaCaption: incomingEvent.mediaCaption,
            commenterUsername: incomingEvent.commenterUsername,
            commentText: incomingEvent.commentText.slice(0, 2200),
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            matchedKeyword: decision.matchedKeyword,
            replyText: decision.replyText,
            replyId: replyResp.id || '',
            status: 'replied',
            source: 'webhook',
            errorMessage: '',
            createdAtIso: new Date().toISOString(),
          });
        } catch (err) {
          releaseWebhookLocks();
          const errMsg = err instanceof Error ? err.message : 'Instagram reply API failed';
          enqueueWebhookLog({
            id: `wh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            igAccountId: account.igAccountId,
            igUsername: account.username,
            commentId: incomingEvent.commentId,
            mediaId: incomingEvent.mediaId,
            mediaType: incomingEvent.mediaType,
            mediaCaption: incomingEvent.mediaCaption,
            commenterUsername: incomingEvent.commenterUsername,
            commentText: incomingEvent.commentText.slice(0, 2200),
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            matchedKeyword: decision.matchedKeyword,
            replyText: decision.replyText,
            replyId: '',
            status: 'failed',
            source: 'webhook',
            errorMessage: errMsg.slice(0, 500),
            createdAtIso: new Date().toISOString(),
          });
        }
      };

      if (delayMs > 0) {
        acctState.pendingScheduledReplies += 1;
        const timer = setTimeout(() => {
          unregisterAccountTimer(targetAccountId, timer);
          void executeSend().finally(() => {
            acctState.pendingScheduledReplies = Math.max(
              0,
              acctState.pendingScheduledReplies - 1,
            );
          });
        }, delayMs);
        registerAccountTimer(targetAccountId, timer);
      } else {
        void executeSend();
      }
    }
  }
});

app.get('/api/webhooks/events', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getMetaSession(sid);
  const active =
    session?.accounts.find((acc) => acc.igAccountId === session.activeAccountId) ||
    session?.accounts[0] ||
    automationRuntime.activeIgAccount;
  const acctState = getAccountRuntime(active?.igAccountId);

  res.json({
    events: automationRuntime.pendingLogs,
    stats: {
      totalReceived: automationRuntime.totalWebhooksReceived,
      lastWebhookAtIso: automationRuntime.lastWebhookAtIso,
      dedupeCacheSize: acctState.processedCommentIds.size,
      repliesLastHour: getAccountHourlyCount(active?.igAccountId),
      replyWindowHours: acctState.settings.replyWindowHours ?? 24,
      lastScanAtIso: acctState.lastScanAtIso,
      pendingScheduledReplies: acctState.pendingScheduledReplies,
      automationEnabled: acctState.settings.automationEnabled,
    },
  });
});

app.post('/api/webhooks/events/ack', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : [];
  acknowledgeWebhookLogs(ids);
  res.json({ ok: true, remaining: automationRuntime.pendingLogs.length });
});

// -----------------------------------------------------------------------------
// 5. Vite Middleware (Dev) & Static Production Server on 0.0.0.0:3000
// -----------------------------------------------------------------------------

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Restore persisted encrypted Meta session (if any) so restarts do not disconnect Instagram
  const restoredAccount = getMostRecentActiveMetaAccount();
  if (restoredAccount && !automationRuntime.activeIgAccount) {
    setActiveWebhookAccount(restoredAccount);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Sheru Auto Reply server running on http://0.0.0.0:${port}`);
  });

  // Active background comment poller (runs every 15s independently for EVERY connected account that has auto-reply enabled)
  setInterval(() => {
    const connected = getAllConnectedMetaAccounts();
    const accountsToPoll =
      connected.length > 0
        ? connected
        : automationRuntime.activeIgAccount
          ? [automationRuntime.activeIgAccount]
          : [];

    for (const account of accountsToPoll) {
      const acctState = getAccountRuntime(account.igAccountId);
      if (!acctState.settings.automationEnabled || acctState.scanInProgress) {
        continue;
      }
      void scanInstagramCommentsAndReply(account, { manual: false }).catch((err) => {
        console.warn(
          `Background comment scan warning (@${account.username}):`,
          err instanceof Error ? err.message : err,
        );
      });
    }
  }, 15_000);
}

startServer();
