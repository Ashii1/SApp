import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
} from '../lib/firebase';
import {
  ackPendingWebhookEvents,
  fetchInstagramMedia,
  fetchMetaAuthStatus,
  fetchPendingWebhookEvents,
  removeMetaAccount,
  scanInstagramCommentsNow,
  selectMetaAccount,
  sendManualInstagramReply,
  syncEngineToServer,
} from '../lib/api';
import {
  sanitizeId,
  sanitizeReplyLogPayload,
  sanitizeSettingsPatch,
  validateAndSanitizeRuleDraft,
  type RuleDraftInput,
} from '../lib/validation';
import {
  SCHEMA_LIMITS,
  type AccountConfig,
  type AutomationRule,
  type DefaultReplyMode,
  type InstagramAccountSummary,
  type InstagramMediaItem,
  type MetaAuthStatus,
  type ReplyLogEntry,
  type WorkspaceSettings,
} from '../types/automation';

const DEFAULT_REPLY_TEMPLATE =
  'Thanks for commenting, {username}! Check your DMs or the link in bio for full details.';

function buildClientReplyDedupKey(commentId: string, replyText: string): string {
  const fp = replyText
    .toLowerCase()
    .replace(/@[a-z0-9._]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return fp ? `${commentId}::${fp}` : commentId;
}

export function useWorkspaceData() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [baseSettings, setBaseSettings] = useState<WorkspaceSettings | null>(null);
  const [accountConfigs, setAccountConfigs] = useState<Record<string, AccountConfig>>({});
  const [allRules, setAllRules] = useState<AutomationRule[]>([]);
  const [allLogs, setAllLogs] = useState<ReplyLogEntry[]>([]);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);

  const [metaStatus, setMetaStatus] = useState<MetaAuthStatus | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [mediaItems, setMediaItems] = useState<InstagramMediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [scanningComments, setScanningComments] = useState(false);
  const [toastMessage, setToastMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const initializedUidRef = useRef<string | null>(null);
  const drainingRef = useRef(false);
  const drainedEventIdsRef = useRef<Set<string>>(new Set());
  const logsRef = useRef<ReplyLogEntry[]>([]);
  const allLogsRef = useRef<ReplyLogEntry[]>([]);

  const showToast = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    setToastMessage({ type, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  }, []);

  // 1. Firebase Auth subscription
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setBaseSettings(null);
        setAccountConfigs({});
        setAllRules([]);
        setAllLogs([]);
        setLoadingWorkspace(false);
        initializedUidRef.current = null;
      }
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in could not be completed.';
      setAuthError(msg);
    }
  }, []);

  const signOutWorkspace = useCallback(async () => {
    await signOut(auth);
  }, []);

  // 2. Refresh Meta OAuth & webhook server status
  const refreshMetaStatus = useCallback(async () => {
    setMetaLoading(true);
    try {
      const status = await fetchMetaAuthStatus();
      setMetaStatus(status);
      return status;
    } catch {
      setMetaStatus(null);
      return null;
    } finally {
      setMetaLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMetaStatus();
  }, [refreshMetaStatus]);

  // 3. Ensure parent workspace document exists before attaching subcollection listeners
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !uid) return;
    let active = true;
    setLoadingWorkspace(true);

    const bootstrapWorkspace = async () => {
      const workspacePath = `users/${uid}`;
      const workspaceRef = doc(db, 'users', uid);
      try {
        const snap = await getDoc(workspaceRef);
        if (!active) return;

        if (snap.exists()) {
          // Hydrate from the one-time read as well as the realtime listener.
          // This prevents every workspace tab remaining on its loading skeleton
          // if the initial snapshot callback is delayed or unavailable.
          setBaseSettings(snap.data() as WorkspaceSettings);
          setLoadingWorkspace(false);
          return;
        }

        if (initializedUidRef.current !== uid) {
          initializedUidRef.current = uid;
          const initialSettings: WorkspaceSettings = {
            ownerId: uid,
            automationEnabled: false,
            defaultMode: 'keywords',
            defaultReplyTemplate: DEFAULT_REPLY_TEMPLATE,
            preventDuplicates: true,
            dedupePerUserPerPost: false,
            replyDelaySeconds: 0,
            ignoreOwnComments: true,
            igAccountId: '',
            igUsername: '',
            igAccountType: '',
            igProfilePictureUrl: '',
          };
          setBaseSettings(initialSettings);
          setLoadingWorkspace(false);
          await setDoc(workspaceRef, {
            ...initialSettings,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        if (active) {
          // Keep the workspace usable if the initial Firestore read is temporarily unavailable.
          // The realtime listener below can replace these defaults with saved settings once it reconnects.
          console.error('Workspace bootstrap failed:', error);
          setBaseSettings({
            ownerId: uid,
            automationEnabled: false,
            defaultMode: 'keywords',
            defaultReplyTemplate: DEFAULT_REPLY_TEMPLATE,
            preventDuplicates: true,
            dedupePerUserPerPost: false,
            replyDelaySeconds: 0,
            ignoreOwnComments: true,
            igAccountId: '',
            igUsername: '',
            igAccountType: '',
            igProfilePictureUrl: '',
          });
          setLoadingWorkspace(false);
          showToast(
            'error',
            'Could not load saved workspace settings. Showing a temporary view while the connection retries.',
          );
        }
      }
    };

    void bootstrapWorkspace();
    return () => {
      active = false;
    };
  }, [authReady, uid]);

  // 4. Subscribe to Workspace Settings, Per-Account Configs, Rules, and Reply Logs
  useEffect(() => {
    if (!authReady || !uid) return;

    const userPath = `users/${uid}`;
    const accountConfigsPath = `users/${uid}/accountConfigs`;
    const rulesPath = `users/${uid}/rules`;
    const logsPath = `users/${uid}/replyLogs`;

    const unsubSettings = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          setBaseSettings(snap.data() as WorkspaceSettings);
          setLoadingWorkspace(false);
        }
      },
      (error) => {
        // Snapshot callbacks run outside React's render lifecycle; throwing here can
        // produce an uncaught browser error. Keep the last known settings on screen.
        const firestoreError = error as { code?: string; message?: string };
        const errorCode = firestoreError?.code || 'unknown';
        const errorMessage = firestoreError?.message || String(error);
        console.error('Workspace settings listener failed:', {
          code: errorCode,
          message: errorMessage,
          path: userPath,
          userId: uid,
        });
        setLoadingWorkspace(false);
        showToast(
          'error',
          `Firestore settings error (${errorCode}): ${errorMessage.slice(0, 220)}`,
        );
      },
    );

    const configsQuery = query(collection(db, 'users', uid, 'accountConfigs'), limit(50));
    const unsubConfigs = onSnapshot(
      configsQuery,
      (snap) => {
        const map: Record<string, AccountConfig> = {};
        for (const d of snap.docs) {
          map[d.id] = d.data() as AccountConfig;
        }
        setAccountConfigs(map);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, accountConfigsPath),
    );

    const rulesQuery = query(
      collection(db, 'users', uid, 'rules'),
      orderBy('priority', 'asc'),
      limit(150),
    );
    const unsubRules = onSnapshot(
      rulesQuery,
      (snap) => {
        const items: AutomationRule[] = snap.docs.map((d) => ({
          ...(d.data() as Omit<AutomationRule, 'id'>),
          id: d.id,
        }));
        setAllRules(items);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, rulesPath),
    );

    const logsQuery = query(
      collection(db, 'users', uid, 'replyLogs'),
      orderBy('createdAt', 'desc'),
      limit(250),
    );
    const unsubLogs = onSnapshot(
      logsQuery,
      (snap) => {
        const items: ReplyLogEntry[] = snap.docs.map((d) => ({
          ...(d.data() as Omit<ReplyLogEntry, 'id'>),
          id: d.id,
        }));
        setAllLogs(items);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, logsPath),
    );

    return () => {
      unsubSettings();
      unsubConfigs();
      unsubRules();
      unsubLogs();
    };
  }, [authReady, uid]);

  // 4b. Derive strictly isolated settings, rules, and logs for the currently active Instagram account
  const activeAccountId = metaStatus?.account?.igAccountId || baseSettings?.igAccountId || '';
  const activeAccountUsername = metaStatus?.account?.username || baseSettings?.igUsername || '';
  const primaryLegacyAccountId =
    metaStatus?.accounts?.[0]?.igAccountId || baseSettings?.igAccountId || '';

  const belongsToAccount = useCallback(
    (itemIgAccountId: string | undefined, targetAccountId: string): boolean => {
      if (!targetAccountId) return true;
      const cleaned = (itemIgAccountId || '').trim();
      if (cleaned) return cleaned === targetAccountId;
      // Preserve legacy unassigned records exclusively under the primary/first Instagram account
      return !primaryLegacyAccountId || targetAccountId === primaryLegacyAccountId;
    },
    [primaryLegacyAccountId],
  );

  const settings = useMemo<WorkspaceSettings | null>(() => {
    if (!baseSettings) return null;
    if (activeAccountId && accountConfigs[activeAccountId]) {
      const cfg = accountConfigs[activeAccountId];
      return {
        ...baseSettings,
        automationEnabled: cfg.automationEnabled,
        defaultMode: cfg.defaultMode,
        defaultReplyTemplate: cfg.defaultReplyTemplate,
        preventDuplicates: cfg.preventDuplicates,
        dedupePerUserPerPost: cfg.dedupePerUserPerPost,
        replyDelaySeconds: cfg.replyDelaySeconds,
        ignoreOwnComments: cfg.ignoreOwnComments,
        replyWindowHours: cfg.replyWindowHours ?? 24,
        maxRepliesPerHour: cfg.maxRepliesPerHour ?? 40,
        blockedKeywords: cfg.blockedKeywords ?? [],
        igAccountId: activeAccountId,
        igUsername: activeAccountUsername || cfg.igUsername,
      };
    }
    // Brand-new secondary Instagram account starts completely clean & paused (never inherits Account 1's rules or toggle)
    if (activeAccountId && primaryLegacyAccountId && activeAccountId !== primaryLegacyAccountId) {
      return {
        ...baseSettings,
        automationEnabled: false,
        defaultMode: 'keywords',
        defaultReplyTemplate: DEFAULT_REPLY_TEMPLATE,
        preventDuplicates: true,
        dedupePerUserPerPost: false,
        replyDelaySeconds: 10,
        ignoreOwnComments: true,
        replyWindowHours: 24,
        maxRepliesPerHour: 40,
        blockedKeywords: [],
        igAccountId: activeAccountId,
        igUsername: activeAccountUsername,
      };
    }
    return {
      ...baseSettings,
      replyWindowHours: baseSettings.replyWindowHours ?? 24,
      maxRepliesPerHour: baseSettings.maxRepliesPerHour ?? 40,
      blockedKeywords: baseSettings.blockedKeywords ?? [],
      igAccountId: activeAccountId || baseSettings.igAccountId,
      igUsername: activeAccountUsername || baseSettings.igUsername,
    };
  }, [baseSettings, accountConfigs, activeAccountId, activeAccountUsername, primaryLegacyAccountId]);

  const rules = useMemo(
    () => allRules.filter((r) => belongsToAccount(r.igAccountId, activeAccountId)),
    [allRules, belongsToAccount, activeAccountId],
  );

  const logs = useMemo(
    () => allLogs.filter((l) => belongsToAccount(l.igAccountId, activeAccountId)),
    [allLogs, belongsToAccount, activeAccountId],
  );

  // Keep refs updated so server sync effects read current dedupe IDs without looping when new logs arrive
  logsRef.current = logs;
  allLogsRef.current = allLogs;

  const accountTagFields = useMemo(
    () =>
      activeAccountId
        ? {
            igAccountId: activeAccountId.slice(0, SCHEMA_LIMITS.ID_MAX_LENGTH),
            igUsername: activeAccountUsername.slice(0, SCHEMA_LIMITS.USERNAME_MAX),
          }
        : {},
    [activeAccountId, activeAccountUsername],
  );

  // 5. Sync connected Meta account metadata into Firestore when Meta OAuth status changes
  const syncInstagramMeta = useCallback(
    async (account: InstagramAccountSummary | null) => {
      if (!uid || !baseSettings) return;
      const nextId = account?.igAccountId || '';
      const nextUser = account?.username || '';
      const nextType = account?.accountType || '';
      const nextPic = account?.profilePictureUrl || '';
      if (
        baseSettings.igAccountId === nextId &&
        baseSettings.igUsername === nextUser &&
        baseSettings.igAccountType === nextType &&
        baseSettings.igProfilePictureUrl === nextPic
      ) {
        return;
      }
      const userPath = `users/${uid}`;
      try {
        await updateDoc(doc(db, 'users', uid), {
          igAccountId: nextId.slice(0, 128),
          igUsername: nextUser.slice(0, 100),
          igAccountType: nextType.slice(0, 64),
          igProfilePictureUrl: nextPic.slice(0, 1024),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
    },
    [uid, baseSettings],
  );

  useEffect(() => {
    if (!uid || !baseSettings || !metaStatus) return;
    if (metaStatus.connected && metaStatus.account) {
      void syncInstagramMeta(metaStatus.account);
    }
  }, [uid, baseSettings, metaStatus, syncInstagramMeta]);

  const [switchingAccount, setSwitchingAccount] = useState(false);

  const switchInstagramAccount = useCallback(
    async (igAccountId: string) => {
      if (!igAccountId || metaStatus?.account?.igAccountId === igAccountId) return;
      setSwitchingAccount(true);
      setMediaItems([]);
      setMediaError(null);
      try {
        const { account } = await selectMetaAccount(igAccountId);
        await refreshMetaStatus();
        await syncInstagramMeta(account);
        showToast('success', `Switched to @${account.username}`);
      } catch (err) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Unable to switch Instagram account.',
        );
      } finally {
        setSwitchingAccount(false);
      }
    },
    [metaStatus?.account?.igAccountId, refreshMetaStatus, syncInstagramMeta, showToast],
  );

  const removeInstagramAccount = useCallback(
    async (igAccountId: string, username?: string) => {
      setSwitchingAccount(true);
      try {
        const { account } = await removeMetaAccount(igAccountId);
        if (!account) {
          setMediaItems([]);
        }
        await refreshMetaStatus();
        await syncInstagramMeta(account);
        showToast(
          'info',
          username
            ? `Removed @${username}.${account ? ` Now active: @${account.username}` : ''}`
            : 'Instagram account removed.',
        );
      } catch (err) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Unable to remove Instagram account.',
        );
      } finally {
        setSwitchingAccount(false);
      }
    },
    [refreshMetaStatus, syncInstagramMeta, showToast],
  );

  // Helper to collect dedupe & seen-skipped IDs from a log slice without causing reactive sync loops
  const collectSyncDedupeIds = useCallback((sourceLogs: ReplyLogEntry[]) => {
    const repliedLogs = sourceLogs.filter(
      (l) => l.status === 'replied' && (l.source === 'webhook' || l.source === 'manual'),
    );
    const recentCommentIdsSet = new Set<string>();
    for (const l of repliedLogs.slice(0, 500)) {
      if (l.commentId) recentCommentIdsSet.add(l.commentId);
      const dedupKey = buildClientReplyDedupKey(l.commentId, l.replyText || '');
      if (dedupKey) recentCommentIdsSet.add(dedupKey);
    }
    const recentUserMediaKeys = repliedLogs
      .filter((l) => l.mediaId)
      .map((l) => `${l.mediaId}:${l.commenterUsername.toLowerCase()}`)
      .slice(0, 500);
    const recentSeenCommentIds = sourceLogs
      .filter((l) => l.status !== 'replied' && l.source === 'webhook' && l.commentId)
      .map((l) => l.commentId)
      .slice(0, 500);
    return {
      recentCommentIds: Array.from(recentCommentIdsSet),
      recentUserMediaKeys,
      recentSeenCommentIds,
    };
  }, []);

  // 6. Debounced sync of active account's settings & rules to Express engine (intentionally excludes `logs` to prevent sync/re-log loops)
  useEffect(() => {
    if (!settings) return;
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
    }
    setSyncState('syncing');
    syncTimerRef.current = window.setTimeout(async () => {
      try {
        const dedupe = collectSyncDedupeIds(logsRef.current);
        await syncEngineToServer({
          settings,
          rules,
          ...dedupe,
        });
        setSyncState('synced');
      } catch {
        setSyncState('error');
      }
    }, 350);

    return () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
    };
  }, [settings, rules, collectSyncDedupeIds]);

  // 6b. Hydrate other connected Instagram accounts into Express so background auto-reply runs for ALL enabled accounts simultaneously
  useEffect(() => {
    if (!baseSettings || !metaStatus?.accounts || metaStatus.accounts.length <= 1) return;
    const secondaryAccounts = metaStatus.accounts.filter(
      (acc) => acc.igAccountId !== activeAccountId,
    );
    if (secondaryAccounts.length === 0) return;

    const timer = window.setTimeout(() => {
      for (const acc of secondaryAccounts) {
        const cfg = accountConfigs[acc.igAccountId];
        const accSettings: WorkspaceSettings = cfg
          ? {
              ...baseSettings,
              automationEnabled: cfg.automationEnabled,
              defaultMode: cfg.defaultMode,
              defaultReplyTemplate: cfg.defaultReplyTemplate,
              preventDuplicates: cfg.preventDuplicates,
              dedupePerUserPerPost: cfg.dedupePerUserPerPost,
              replyDelaySeconds: cfg.replyDelaySeconds,
              ignoreOwnComments: cfg.ignoreOwnComments,
              replyWindowHours: cfg.replyWindowHours ?? 24,
              maxRepliesPerHour: cfg.maxRepliesPerHour ?? 40,
              blockedKeywords: cfg.blockedKeywords ?? [],
              igAccountId: acc.igAccountId,
              igUsername: acc.username,
            }
          : acc.igAccountId === primaryLegacyAccountId
            ? {
                ...baseSettings,
                replyWindowHours: baseSettings.replyWindowHours ?? 24,
                maxRepliesPerHour: baseSettings.maxRepliesPerHour ?? 40,
                blockedKeywords: baseSettings.blockedKeywords ?? [],
                igAccountId: acc.igAccountId,
                igUsername: acc.username,
              }
            : {
                ...baseSettings,
                automationEnabled: false,
                defaultMode: 'keywords',
                defaultReplyTemplate: DEFAULT_REPLY_TEMPLATE,
                preventDuplicates: true,
                dedupePerUserPerPost: false,
                replyDelaySeconds: 10,
                ignoreOwnComments: true,
                replyWindowHours: 24,
                maxRepliesPerHour: 40,
                blockedKeywords: [],
                igAccountId: acc.igAccountId,
                igUsername: acc.username,
              };

        const accRules = allRules.filter((r) => belongsToAccount(r.igAccountId, acc.igAccountId));
        const accLogs = allLogsRef.current.filter((l) =>
          belongsToAccount(l.igAccountId, acc.igAccountId),
        );
        const dedupe = collectSyncDedupeIds(accLogs);

        void syncEngineToServer({
          settings: accSettings,
          rules: accRules,
          ...dedupe,
        }).catch(() => {
          // Non-fatal background sync for secondary account
        });
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    baseSettings,
    metaStatus?.accounts,
    activeAccountId,
    accountConfigs,
    primaryLegacyAccountId,
    allRules,
    belongsToAccount,
    collectSyncDedupeIds,
  ]);

  // 7. Drain live webhook events processed on the server into persistent Firestore replyLogs
  const drainWebhookEvents = useCallback(
    async (notifyIfEmpty = false) => {
      if (!uid || !settings) return 0;
      if (drainingRef.current) return 0;
      drainingRef.current = true;
      try {
        let events: Awaited<ReturnType<typeof fetchPendingWebhookEvents>>['events'];
        try {
          const resp = await fetchPendingWebhookEvents();
          events = resp.events;
        } catch (networkErr) {
          // Transient backend restart or offline fetch — never misreport as a Firestore write error
          if (notifyIfEmpty) {
            showToast(
              'error',
              networkErr instanceof Error
                ? `Could not reach server: ${networkErr.message}`
                : 'Could not reach server to sync webhooks.',
            );
          }
          return 0;
        }

        if (events.length === 0) {
          if (notifyIfEmpty) {
            showToast('info', 'No new webhook events waiting in the server queue.');
          }
          return 0;
        }

        // Filter out any event IDs already committed in this session (prevents hitting allow update: if false)
        const alreadyDrainedIds: string[] = [];
        const freshEvents = events.filter((ev) => {
          if (drainedEventIdsRef.current.has(ev.id)) {
            alreadyDrainedIds.push(ev.id);
            return false;
          }
          return true;
        });

        if (alreadyDrainedIds.length > 0) {
          try {
            await ackPendingWebhookEvents(alreadyDrainedIds);
          } catch {
            // Safe to retry ack on next poll; drainedEventIdsRef prevents duplicate writes
          }
        }

        if (freshEvents.length === 0) {
          return 0;
        }

        // Commit in chunks of 4 so even 4 logs + 4 rule updates stay strictly under Firestore's 20-lookup batch cap
        const CHUNK_SIZE = 4;
        let totalSynced = 0;

        for (let i = 0; i < freshEvents.length; i += CHUNK_SIZE) {
          const chunk = freshEvents.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          const chunkAckIds: string[] = [];
          const ruleHitCounts = new Map<string, number>();

          for (const ev of chunk) {
            const logId = sanitizeId(ev.id);
            const payload = sanitizeReplyLogPayload({
              ownerId: uid,
              igAccountId: ev.igAccountId || activeAccountId || undefined,
              igUsername: ev.igUsername || activeAccountUsername || undefined,
              commentId: ev.commentId,
              mediaId: ev.mediaId,
              mediaType: ev.mediaType,
              mediaCaption: ev.mediaCaption,
              commenterUsername: ev.commenterUsername,
              commentText: ev.commentText,
              matchedRuleId: ev.matchedRuleId,
              matchedRuleName: ev.matchedRuleName,
              matchedKeyword: ev.matchedKeyword,
              replyText: ev.replyText,
              replyId: ev.replyId,
              status: ev.status,
              source: ev.source === 'manual' ? 'manual' : 'webhook',
              errorMessage: ev.errorMessage,
            });
            batch.set(doc(db, 'users', uid, 'replyLogs', logId), {
              ...payload,
              createdAt: serverTimestamp(),
            });
            chunkAckIds.push(ev.id);

            if (ev.status === 'replied' && ev.matchedRuleId && ev.matchedRuleId !== 'default_all') {
              const existsInRules = allRules.some((r) => r.id === ev.matchedRuleId);
              if (existsInRules) {
                ruleHitCounts.set(ev.matchedRuleId, (ruleHitCounts.get(ev.matchedRuleId) || 0) + 1);
              }
            }
          }

          for (const [ruleId, delta] of ruleHitCounts.entries()) {
            batch.update(doc(db, 'users', uid, 'rules', ruleId), {
              hitCount: increment(delta),
              updatedAt: serverTimestamp(),
            });
          }

          try {
            await batch.commit();
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `users/${uid}/replyLogs`);
          }

          for (const ackId of chunkAckIds) {
            drainedEventIdsRef.current.add(ackId);
          }
          if (drainedEventIdsRef.current.size > 2000) {
            drainedEventIdsRef.current.clear();
          }
          try {
            await ackPendingWebhookEvents(chunkAckIds);
          } catch {
            // Safe to retry ack on next poll; drainedEventIdsRef prevents duplicate writes
          }
          totalSynced += chunkAckIds.length;
        }

        try {
          await refreshMetaStatus();
        } catch {
          // Non-fatal status refresh failure
        }
        if (totalSynced > 0) {
          showToast('success', `Synced ${totalSynced} webhook event${totalSynced === 1 ? '' : 's'} to history.`);
        }
        return totalSynced;
      } finally {
        drainingRef.current = false;
      }
    },
    [uid, settings, allRules, activeAccountId, activeAccountUsername, refreshMetaStatus, showToast],
  );

  const anyAccountAutomationEnabled = useMemo(() => {
    if (settings?.automationEnabled) return true;
    return Object.values(accountConfigs).some((cfg) => cfg.automationEnabled);
  }, [settings?.automationEnabled, accountConfigs]);

  useEffect(() => {
    if (!authReady || !uid || !settings) return;
    // Drain once when automation is turned on (or on initial load if any events were left over)
    void drainWebhookEvents(false);
    // Do NOT keep polling the server every 10s when auto-reply is turned OFF across all accounts
    if (!metaStatus?.connected || !anyAccountAutomationEnabled) return;
    const timer = window.setInterval(() => {
      void drainWebhookEvents(false);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [authReady, uid, Boolean(settings), metaStatus?.connected, anyAccountAutomationEnabled]);

  const scanCommentsNow = useCallback(async (mediaId?: string) => {
    if (!settings?.automationEnabled) {
      showToast(
        'info',
        `Auto-reply is turned OFF for @${activeAccountUsername || 'this account'}. Turn Auto-Reply On first to check and reply to comments.`,
      );
      return;
    }

    setScanningComments(true);
    try {
      // Ensure the backend engine always has the exact latest settings & rules before scanning
      const dedupe = collectSyncDedupeIds(logsRef.current);
      await syncEngineToServer({
        settings,
        rules,
        ...dedupe,
      });

      const summary = await scanInstagramCommentsNow(mediaId);
      if (summary.paused) {
        showToast(
          'info',
          `Auto-reply is stopped for @${activeAccountUsername || 'this account'}. No comments were fetched.`,
        );
        return;
      }

      await drainWebhookEvents(false);
      await refreshMetaStatus();

      const olderNote =
        (summary.skippedOlderThanWindow || 0) > 0
          ? ` (${summary.skippedOlderThanWindow} older comment${summary.skippedOlderThanWindow === 1 ? '' : 's'} outside your ${summary.replyWindowHours}h window skipped)`
          : '';

      if (summary.replied > 0) {
        showToast(
          'success',
          `Checked ${summary.scannedComments} comments newest-first — sent ${summary.replied} auto-${summary.replied === 1 ? 'reply' : 'replies'}${olderNote}.`,
        );
      } else if ((summary.scheduled || 0) > 0) {
        const delaySec = settings?.replyDelaySeconds || 0;
        showToast(
          'success',
          `Matched ${summary.scheduled} newest comment${summary.scheduled === 1 ? '' : 's'} — queued in newest-to-oldest order (${delaySec}s delay)${olderNote}.`,
        );
      } else if (summary.skippedOwn > 0) {
        showToast(
          'info',
          `Found ${summary.skippedOwn} comment(s) from your own account, skipped because "Ignore my own comments" is enabled.`,
        );
      } else if (summary.failed > 0) {
        showToast(
          'error',
          `Matched a rule, but Instagram returned an error: ${summary.errors[0] || 'Unable to post reply.'}`,
        );
      } else if (summary.errors.length > 0) {
        showToast('error', summary.errors[0]);
      } else if (summary.skippedNoMatch > 0) {
        showToast(
          'info',
          `Checked ${summary.scannedComments} comment(s) newest-first: none matched your active rules${olderNote}.`,
        );
      } else {
        showToast(
          'info',
          `Checked ${summary.scannedPosts} post(s) and ${summary.scannedComments} recent comment(s) newest-first — no new replies needed${olderNote}.`,
        );
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to scan Instagram comments.');
    } finally {
      setScanningComments(false);
    }
  }, [
    settings,
    rules,
    activeAccountUsername,
    collectSyncDedupeIds,
    drainWebhookEvents,
    refreshMetaStatus,
    showToast,
  ]);

  // 8. Fetch real Reels & Posts from Meta Graph API when connected
  const loadInstagramMedia = useCallback(async () => {
    if (!metaStatus?.connected) {
      setMediaItems([]);
      return;
    }
    setMediaLoading(true);
    setMediaError(null);
    try {
      const items = await fetchInstagramMedia();
      setMediaItems(items);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Unable to load Instagram posts.');
    } finally {
      setMediaLoading(false);
    }
  }, [metaStatus?.connected]);

  useEffect(() => {
    if (metaStatus?.connected) {
      void loadInstagramMedia();
    } else {
      setMediaItems([]);
    }
  }, [metaStatus?.connected, metaStatus?.account?.igAccountId, loadInstagramMedia]);

  // 9. Firestore CRUD mutations (isolated per active Instagram account)
  const toggleMasterAutomation = useCallback(async () => {
    if (!uid || !settings) return;
    const nextValue = !settings.automationEnabled;

    // Persist the user's choice first. A slow/unavailable Express sync must never
    // block the Firestore update or leave the toggle appearing unresponsive.
    if (activeAccountId && SCHEMA_LIMITS.ID_PATTERN.test(activeAccountId)) {
      const configPath = `users/${uid}/accountConfigs/${activeAccountId}`;
      const configRef = doc(db, 'users', uid, 'accountConfigs', activeAccountId);
      try {
        if (accountConfigs[activeAccountId]) {
          await updateDoc(configRef, {
            automationEnabled: nextValue,
            updatedAt: serverTimestamp(),
          });
        } else {
          const sanitized = sanitizeSettingsPatch({
            automationEnabled: nextValue,
            defaultMode: settings.defaultMode,
            defaultReplyTemplate: settings.defaultReplyTemplate,
            preventDuplicates: settings.preventDuplicates,
            dedupePerUserPerPost: settings.dedupePerUserPerPost,
            replyDelaySeconds: settings.replyDelaySeconds,
            ignoreOwnComments: settings.ignoreOwnComments,
            replyWindowHours: settings.replyWindowHours ?? 24,
            maxRepliesPerHour: settings.maxRepliesPerHour ?? 40,
            blockedKeywords: settings.blockedKeywords ?? [],
          });
          await setDoc(configRef, {
            ownerId: uid,
            igAccountId: activeAccountId,
            igUsername: activeAccountUsername.slice(0, SCHEMA_LIMITS.USERNAME_MAX),
            ...sanitized,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, configPath);
        return;
      }
    } else {
      const userPath = `users/${uid}`;
      try {
        await updateDoc(doc(db, 'users', uid), {
          automationEnabled: nextValue,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
        return;
      }
    }

    // Firestore is now the source of truth. Sync the engine afterwards; the
    // settings subscription also triggers the normal retrying sync effect.
    try {
      const dedupe = collectSyncDedupeIds(logsRef.current);
      await syncEngineToServer({
        settings: { ...settings, automationEnabled: nextValue },
        rules,
        ...dedupe,
      });
    } catch (error) {
      console.error('Automation engine sync failed:', error);

      // If enabling could not be acknowledged by the backend, revert Firestore
      // to OFF so the UI never claims automation is running when it is not.
      if (nextValue) {
        try {
          if (activeAccountId && SCHEMA_LIMITS.ID_PATTERN.test(activeAccountId)) {
            await updateDoc(doc(db, 'users', uid, 'accountConfigs', activeAccountId), {
              automationEnabled: false,
              updatedAt: serverTimestamp(),
            });
          } else {
            await updateDoc(doc(db, 'users', uid), {
              automationEnabled: false,
              updatedAt: serverTimestamp(),
            });
          }
        } catch (rollbackError) {
          console.error('Could not roll back failed Auto-Reply enable:', rollbackError);
        }
      }

      showToast(
        'error',
        error instanceof Error
          ? error.message
          : 'The automation service could not confirm the connection. Auto-Reply was not enabled.',
      );
      return;
    }

    void refreshMetaStatus();
    showToast(
      'success',
      nextValue
        ? activeAccountId
          ? `Auto-reply resumed for @${activeAccountUsername || 'this account'} (newest comments first).`
          : 'Auto-reply resumed (processing newest comments first).'
        : activeAccountId
          ? `Auto-reply stopped completely for @${activeAccountUsername || 'this account'}. No comments will be fetched until turned back on.`
          : 'Auto-reply stopped completely. No comments will be fetched until turned back on.',
    );
  }, [
    uid,
    settings,
    rules,
    activeAccountId,
    activeAccountUsername,
    accountConfigs,
    collectSyncDedupeIds,
    refreshMetaStatus,
    showToast,
  ]);

  const updateWorkspaceSettings = useCallback(
    async (patch: {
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
    }) => {
      if (!uid) return;
      const sanitized = sanitizeSettingsPatch(patch);

      if (activeAccountId && SCHEMA_LIMITS.ID_PATTERN.test(activeAccountId)) {
        const configPath = `users/${uid}/accountConfigs/${activeAccountId}`;
        const configRef = doc(db, 'users', uid, 'accountConfigs', activeAccountId);
        try {
          if (accountConfigs[activeAccountId]) {
            await updateDoc(configRef, {
              igUsername: activeAccountUsername.slice(0, SCHEMA_LIMITS.USERNAME_MAX),
              ...sanitized,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(configRef, {
              ownerId: uid,
              igAccountId: activeAccountId,
              igUsername: activeAccountUsername.slice(0, SCHEMA_LIMITS.USERNAME_MAX),
              ...sanitized,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          showToast(
            'success',
            `Saved settings for @${activeAccountUsername || 'this account'}.`,
          );
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, configPath);
        }
        return;
      }

      const userPath = `users/${uid}`;
      try {
        await updateDoc(doc(db, 'users', uid), {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
        showToast('success', 'Automation settings saved.');
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
    },
    [uid, activeAccountId, activeAccountUsername, accountConfigs, showToast],
  );

  const selectSingleMediaForAutoReply = useCallback(
    async (media: InstagramMediaItem, customReplyText?: string): Promise<boolean> => {
      if (!uid || !settings) return false;
      const targetId = media.id.trim();
      if (!targetId) return false;

      const existingForTarget = rules.find(
        (r) => r.scope === 'media' && r.mediaId.trim() === targetId,
      );
      const effectiveReplyText = (
        customReplyText ??
        existingForTarget?.replyText ??
        settings.defaultReplyTemplate ??
        DEFAULT_REPLY_TEMPLATE
      )
        .trim()
        .slice(0, 1000);

      if (!effectiveReplyText) {
        showToast('error', 'Enter a reply message first before selecting a post.');
        return false;
      }

      const shortCaption = media.caption
        ? media.caption.slice(0, 42) + (media.caption.length > 42 ? '…' : '')
        : `${media.mediaType} ${targetId.slice(-6)}`;

      const targetDraft: RuleDraftInput = {
        name: existingForTarget?.name || `Selected Post — ${shortCaption}`,
        scope: 'media',
        mediaId: targetId,
        mediaCaption: (media.caption || existingForTarget?.mediaCaption || '').slice(0, 300),
        mediaType: media.mediaType,
        mediaThumbnailUrl: (media.thumbnailUrl || existingForTarget?.mediaThumbnailUrl || '').slice(
          0,
          1024,
        ),
        triggerType:
          existingForTarget &&
          existingForTarget.triggerType === 'keywords' &&
          existingForTarget.keywords.length > 0
            ? 'keywords'
            : 'all_comments',
        matchType: existingForTarget?.matchType || 'contains',
        keywords:
          existingForTarget &&
          existingForTarget.triggerType === 'keywords' &&
          existingForTarget.keywords.length > 0
            ? existingForTarget.keywords
            : [],
        replyText: effectiveReplyText,
        priority: 1,
        enabled: true,
      };

      const check = validateAndSanitizeRuleDraft(targetDraft);
      if (!check.valid || !check.sanitized) {
        showToast('error', check.error || 'Could not configure rule for selected post.');
        return false;
      }

      // 1. Pause EVERY other enabled rule (both global rules and other posts' rules) in safe chunks of 4
      const rulesToPause = rules.filter(
        (r) => r.enabled && r.id !== existingForTarget?.id,
      );
      const CHUNK_SIZE = 4;
      for (let i = 0; i < rulesToPause.length; i += CHUNK_SIZE) {
        const chunk = rulesToPause.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const r of chunk) {
          batch.update(doc(db, 'users', uid, 'rules', r.id), {
            enabled: false,
            updatedAt: serverTimestamp(),
          });
        }
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}/rules`);
        }
      }

      // 2. Create or update+enable the single rule for the selected post
      const targetRuleId =
        existingForTarget?.id ||
        sanitizeId(`media_${targetId.slice(-10)}_${Date.now().toString(36)}`);
      const targetRulePath = `users/${uid}/rules/${targetRuleId}`;
      try {
        if (existingForTarget) {
          await updateDoc(doc(db, 'users', uid, 'rules', targetRuleId), {
            ...accountTagFields,
            ...check.sanitized,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'users', uid, 'rules', targetRuleId), {
            ownerId: uid,
            ...accountTagFields,
            ...check.sanitized,
            hitCount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, targetRulePath);
      }

      // 3. Push the locked single-post config to Express immediately (no 450ms debounce gap)
      const nextRulesSnapshot: AutomationRule[] = [
        ...rules
          .filter((r) => r.id !== targetRuleId)
          .map((r) => ({ ...r, enabled: false })),
        {
          id: targetRuleId,
          ownerId: uid,
          ...accountTagFields,
          ...check.sanitized,
          hitCount: existingForTarget?.hitCount || 0,
          createdAt: existingForTarget?.createdAt,
          updatedAt: existingForTarget?.updatedAt,
        },
      ];
      try {
        await syncEngineToServer({
          settings,
          rules: nextRulesSnapshot,
          recentCommentIds: [],
          recentUserMediaKeys: [],
        });
      } catch {
        // Non-fatal: reactive sync effect will also retry
      }

      showToast(
        'success',
        `Locked auto-reply to ONLY "${shortCaption}". All other posts/episodes are paused.`,
      );
      return true;
    },
    [uid, settings, rules, accountTagFields, showToast],
  );

  const addMediaToAutoReply = useCallback(
    async (media: InstagramMediaItem, customReplyText?: string): Promise<boolean> => {
      if (!uid || !settings) return false;
      const targetId = media.id.trim();
      if (!targetId) return false;

      const existingForTarget = rules.find(
        (r) => r.scope === 'media' && r.mediaId.trim() === targetId,
      );
      const effectiveReplyText = (
        customReplyText ??
        existingForTarget?.replyText ??
        settings.defaultReplyTemplate ??
        DEFAULT_REPLY_TEMPLATE
      )
        .trim()
        .slice(0, 1000);

      if (!effectiveReplyText) {
        showToast('error', 'Enter a reply message first before adding a post.');
        return false;
      }

      const shortCaption = media.caption
        ? media.caption.slice(0, 42) + (media.caption.length > 42 ? '…' : '')
        : `${media.mediaType} ${targetId.slice(-6)}`;

      const targetDraft: RuleDraftInput = {
        name: existingForTarget?.name || `Selected Post — ${shortCaption}`,
        scope: 'media',
        mediaId: targetId,
        mediaCaption: (media.caption || existingForTarget?.mediaCaption || '').slice(0, 300),
        mediaType: media.mediaType,
        mediaThumbnailUrl: (media.thumbnailUrl || existingForTarget?.mediaThumbnailUrl || '').slice(
          0,
          1024,
        ),
        triggerType:
          existingForTarget &&
          existingForTarget.triggerType === 'keywords' &&
          existingForTarget.keywords.length > 0
            ? 'keywords'
            : 'all_comments',
        matchType: existingForTarget?.matchType || 'contains',
        keywords:
          existingForTarget &&
          existingForTarget.triggerType === 'keywords' &&
          existingForTarget.keywords.length > 0
            ? existingForTarget.keywords
            : [],
        replyText: effectiveReplyText,
        priority: existingForTarget?.priority || 5,
        enabled: true,
      };

      const check = validateAndSanitizeRuleDraft(targetDraft);
      if (!check.valid || !check.sanitized) {
        showToast('error', check.error || 'Could not configure rule for selected post.');
        return false;
      }

      // Pause global rules only — KEEP all other already-selected Reel/Post rules active!
      const globalRulesToPause = rules.filter((r) => r.enabled && r.scope === 'global');
      const CHUNK_SIZE = 4;
      for (let i = 0; i < globalRulesToPause.length; i += CHUNK_SIZE) {
        const chunk = globalRulesToPause.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const r of chunk) {
          batch.update(doc(db, 'users', uid, 'rules', r.id), {
            enabled: false,
            updatedAt: serverTimestamp(),
          });
        }
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}/rules`);
        }
      }

      const targetRuleId =
        existingForTarget?.id ||
        sanitizeId(`media_${targetId.slice(-10)}_${Date.now().toString(36)}`);
      const targetRulePath = `users/${uid}/rules/${targetRuleId}`;
      try {
        if (existingForTarget) {
          await updateDoc(doc(db, 'users', uid, 'rules', targetRuleId), {
            ...accountTagFields,
            ...check.sanitized,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'users', uid, 'rules', targetRuleId), {
            ownerId: uid,
            ...accountTagFields,
            ...check.sanitized,
            hitCount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, targetRulePath);
      }

      const nextRulesSnapshot: AutomationRule[] = [
        ...rules
          .filter((r) => r.id !== targetRuleId)
          .map((r) => (r.scope === 'global' ? { ...r, enabled: false } : r)),
        {
          id: targetRuleId,
          ownerId: uid,
          ...accountTagFields,
          ...check.sanitized,
          hitCount: existingForTarget?.hitCount || 0,
          createdAt: existingForTarget?.createdAt,
          updatedAt: existingForTarget?.updatedAt,
        },
      ];
      try {
        await syncEngineToServer({
          settings,
          rules: nextRulesSnapshot,
          recentCommentIds: [],
          recentUserMediaKeys: [],
        });
      } catch {
        // Non-fatal
      }

      const activeSelectedCount = nextRulesSnapshot.filter(
        (r) => r.enabled && r.scope === 'media' && r.mediaId.trim().length > 0,
      ).length;
      showToast(
        'success',
        `Added "${shortCaption}" — now replying on ${activeSelectedCount} selected Reel/Post${activeSelectedCount === 1 ? '' : 's'} only.`,
      );
      return true;
    },
    [uid, settings, rules, accountTagFields, showToast],
  );

  const unlockAllMediaForAutoReply = useCallback(async () => {
    if (!uid || !settings) return;
    const activeMediaRules = rules.filter((r) => r.scope === 'media' && r.enabled);
    if (activeMediaRules.length === 0) return;

    const CHUNK_SIZE = 4;
    for (let i = 0; i < activeMediaRules.length; i += CHUNK_SIZE) {
      const chunk = activeMediaRules.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const r of chunk) {
        batch.update(doc(db, 'users', uid, 'rules', r.id), {
          enabled: false,
          updatedAt: serverTimestamp(),
        });
      }
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${uid}/rules`);
      }
    }

    const nextRulesSnapshot = rules.map((r) =>
      r.scope === 'media' ? { ...r, enabled: false } : r,
    );
    try {
      await syncEngineToServer({
        settings,
        rules: nextRulesSnapshot,
        recentCommentIds: [],
        recentUserMediaKeys: [],
      });
    } catch {
      // Non-fatal
    }

    showToast('info', 'Switched to All Reels & Posts mode (per-post lock removed).');
  }, [uid, settings, rules, showToast]);

  const updateSelectedMediaReplyText = useCallback(
    async (rule: AutomationRule, nextReplyText: string): Promise<boolean> => {
      if (!uid || !settings) return false;
      const trimmed = nextReplyText.trim().slice(0, 1000);
      if (!trimmed) {
        showToast('error', 'Reply message cannot be empty.');
        return false;
      }
      const check = validateAndSanitizeRuleDraft({
        name: rule.name,
        scope: rule.scope,
        mediaId: rule.mediaId,
        mediaCaption: rule.mediaCaption,
        mediaType: rule.mediaType,
        mediaThumbnailUrl: rule.mediaThumbnailUrl,
        triggerType: rule.triggerType,
        matchType: rule.matchType,
        keywords: rule.keywords,
        replyText: trimmed,
        priority: rule.priority,
        enabled: rule.enabled,
      });
      if (!check.valid || !check.sanitized) {
        showToast('error', check.error || 'Invalid reply message.');
        return false;
      }
      const rulePath = `users/${uid}/rules/${rule.id}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'rules', rule.id), {
          ...check.sanitized,
          updatedAt: serverTimestamp(),
        });
        // Immediately sync so server uses the updated reply message right away
        const nextRulesSnapshot = rules.map((r) =>
          r.id === rule.id ? { ...r, ...check.sanitized } : r,
        );
        try {
          await syncEngineToServer({
            settings,
            rules: nextRulesSnapshot,
            recentCommentIds: [],
            recentUserMediaKeys: [],
          });
        } catch {
          // Non-fatal
        }
        showToast('success', 'Updated reply message for your selected Reel/Post.');
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, rulePath);
      }
    },
    [uid, settings, rules, showToast],
  );

  const createRule = useCallback(
    async (draft: RuleDraftInput): Promise<boolean> => {
      if (!uid) return false;
      const check = validateAndSanitizeRuleDraft(draft);
      if (!check.valid || !check.sanitized) {
        showToast('error', check.error || 'Please check rule fields.');
        return false;
      }
      const ruleId = sanitizeId(`rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const rulePath = `users/${uid}/rules/${ruleId}`;
      try {
        await setDoc(doc(db, 'users', uid, 'rules', ruleId), {
          ownerId: uid,
          ...accountTagFields,
          ...check.sanitized,
          hitCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        showToast('success', `Created rule "${check.sanitized.name}".`);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, rulePath);
      }
    },
    [uid, accountTagFields, showToast],
  );

  const updateRule = useCallback(
    async (ruleId: string, draft: RuleDraftInput): Promise<boolean> => {
      if (!uid) return false;
      const check = validateAndSanitizeRuleDraft(draft);
      if (!check.valid || !check.sanitized) {
        showToast('error', check.error || 'Please check rule fields.');
        return false;
      }
      const rulePath = `users/${uid}/rules/${ruleId}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'rules', ruleId), {
          ...check.sanitized,
          updatedAt: serverTimestamp(),
        });
        showToast('success', `Updated rule "${check.sanitized.name}".`);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, rulePath);
      }
    },
    [uid, showToast],
  );

  const toggleRule = useCallback(
    async (rule: AutomationRule) => {
      if (!uid) return;
      const rulePath = `users/${uid}/rules/${rule.id}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'rules', rule.id), {
          enabled: !rule.enabled,
          updatedAt: serverTimestamp(),
        });
        showToast('info', `${rule.name} ${!rule.enabled ? 'enabled' : 'paused'}.`);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, rulePath);
      }
    },
    [uid, showToast],
  );

  const deleteRule = useCallback(
    async (rule: AutomationRule) => {
      if (!uid) return;
      const rulePath = `users/${uid}/rules/${rule.id}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'rules', rule.id));
        showToast('info', `Deleted rule "${rule.name}".`);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, rulePath);
      }
    },
    [uid, showToast],
  );

  const recordLogEntry = useCallback(
    async (entry: Omit<ReplyLogEntry, 'id' | 'ownerId' | 'createdAt'>) => {
      if (!uid) return;
      const logId = sanitizeId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const logPath = `users/${uid}/replyLogs/${logId}`;
      const payload = sanitizeReplyLogPayload({
        ...entry,
        igAccountId: entry.igAccountId || activeAccountId || undefined,
        igUsername: entry.igUsername || activeAccountUsername || undefined,
        ownerId: uid,
      });
      try {
        await setDoc(doc(db, 'users', uid, 'replyLogs', logId), {
          ...payload,
          createdAt: serverTimestamp(),
        });
        if (
          payload.status === 'replied' &&
          payload.matchedRuleId &&
          payload.matchedRuleId !== 'default_all' &&
          allRules.some((r) => r.id === payload.matchedRuleId)
        ) {
          await updateDoc(doc(db, 'users', uid, 'rules', payload.matchedRuleId), {
            hitCount: increment(1),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, logPath);
      }
    },
    [uid, allRules, activeAccountId, activeAccountUsername],
  );

  const sendManualReplyToComment = useCallback(
    async (entry: ReplyLogEntry, replyMessage: string): Promise<boolean> => {
      if (!uid) return false;
      const trimmed = replyMessage.trim().slice(0, SCHEMA_LIMITS.REPLY_TEXT_MAX);
      if (!trimmed) {
        showToast('error', 'Enter a reply message first.');
        return false;
      }
      try {
        const resp = await sendManualInstagramReply({
          commentId: entry.commentId,
          message: trimmed,
          mediaId: entry.mediaId,
          commenterUsername: entry.commenterUsername,
        });
        await recordLogEntry({
          igAccountId: resp.igAccountId || activeAccountId,
          igUsername: resp.igUsername || activeAccountUsername,
          commentId: entry.commentId,
          mediaId: entry.mediaId,
          mediaType: entry.mediaType,
          mediaCaption: entry.mediaCaption,
          commenterUsername: entry.commenterUsername,
          commentText: entry.commentText,
          matchedRuleId: '',
          matchedRuleName: 'Manual Reply',
          matchedKeyword: '',
          replyText: trimmed,
          replyId: resp.replyId || '',
          status: 'replied',
          source: 'manual',
          errorMessage: '',
        });
        await refreshMetaStatus();
        showToast('success', `Replied to @${entry.commenterUsername} on Instagram.`);
        return true;
      } catch (err) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Unable to send manual reply to Instagram.',
        );
        return false;
      }
    },
    [uid, activeAccountId, activeAccountUsername, recordLogEntry, refreshMetaStatus, showToast],
  );

  const deleteLogEntry = useCallback(
    async (logId: string) => {
      if (!uid) return;
      const logPath = `users/${uid}/replyLogs/${logId}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'replyLogs', logId));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, logPath);
      }
    },
    [uid],
  );

  const loadStarterRules = useCallback(async () => {
    if (!uid) return;
    const starter: RuleDraftInput[] = [
      {
        name: 'Pricing & Details Inquiry',
        scope: 'global',
        mediaId: '',
        mediaCaption: '',
        mediaType: 'ALL',
        mediaThumbnailUrl: '',
        triggerType: 'keywords',
        matchType: 'contains',
        keywords: ['price', 'cost', 'rate', 'how much'],
        replyText: 'Hey {username}, thanks for asking! Pricing and full details are in our bio link — feel free to DM us too.',
        priority: 10,
        enabled: true,
      },
      {
        name: 'Link & Resource Request',
        scope: 'global',
        mediaId: '',
        mediaCaption: '',
        mediaType: 'REELS',
        mediaThumbnailUrl: '',
        triggerType: 'keywords',
        matchType: 'contains',
        keywords: ['link', 'send', 'where to buy', 'info'],
        replyText: 'Hi {username}! We just dropped the direct link in our bio — check it out and let us know if you need help.',
        priority: 20,
        enabled: true,
      },
      {
        name: 'Collab & Business Inquiries',
        scope: 'global',
        mediaId: '',
        mediaCaption: '',
        mediaType: 'ALL',
        mediaThumbnailUrl: '',
        triggerType: 'keywords',
        matchType: 'contains',
        keywords: ['collab', 'collaboration', 'sponsor', 'partner'],
        replyText: 'Appreciate you reaching out, {username}! Send us a DM with your idea and we will get right back to you.',
        priority: 30,
        enabled: true,
      },
    ];

    const batch = writeBatch(db);
    starter.forEach((draft, idx) => {
      const ruleId = sanitizeId(`starter_${Date.now()}_${idx}`);
      batch.set(doc(db, 'users', uid, 'rules', ruleId), {
        ownerId: uid,
        ...accountTagFields,
        ...draft,
        hitCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    try {
      await batch.commit();
      showToast('success', 'Added 3 starter keyword rules to this account.');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/rules`);
    }
  }, [uid, accountTagFields, showToast]);

  return {
    user,
    authReady,
    authError,
    signInWithGoogle,
    signOutWorkspace,
    settings,
    rules,
    logs,
    allLogs,
    activeAccountId,
    loadingWorkspace,
    metaStatus,
    metaLoading,
    switchingAccount,
    refreshMetaStatus,
    switchInstagramAccount,
    removeInstagramAccount,
    mediaItems,
    mediaLoading,
    mediaError,
    loadInstagramMedia,
    syncState,
    toastMessage,
    showToast,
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
  };
}
