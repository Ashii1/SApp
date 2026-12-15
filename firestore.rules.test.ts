/**
 * Payload-First Security TDD specification for Sheru Auto Reply Firestore rules.
 * Each test case asserts that the corresponding "Dirty Dozen" payload is denied.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'get' | 'list' | 'delete';
  path: string;
  auth: { uid: string; emailVerified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const dirtyDozenCases: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Workspace Create',
    operation: 'create',
    path: '/users/victim_uid',
    auth: { uid: 'attacker_uid', emailVerified: true },
    payload: { ownerId: 'attacker_uid', automationEnabled: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    operation: 'create',
    path: '/users/unverified_uid',
    auth: { uid: 'unverified_uid', emailVerified: false },
    payload: { ownerId: 'unverified_uid', automationEnabled: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on Settings',
    operation: 'update',
    path: '/users/owner_uid',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: { automationEnabled: true, isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Orphaned Subcollection Write without Parent Workspace',
    operation: 'create',
    path: '/users/orphan_uid/rules/rule_1',
    auth: { uid: 'orphan_uid', emailVerified: true },
    payload: { ownerId: 'orphan_uid', name: 'Price Rule', replyText: 'DM sent!' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Cross-Tenant Rule List Attempt',
    operation: 'list',
    path: '/users/victim_uid/rules',
    auth: { uid: 'attacker_uid', emailVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'ID Poisoning on Rule Document ID',
    operation: 'create',
    path: `/users/owner_uid/rules/${'x'.repeat(180)}`,
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'owner_uid', name: 'Bad ID', replyText: 'Hi' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Client Timestamp Forgery',
    operation: 'create',
    path: '/users/owner_uid/rules/rule_ts',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: {
      ownerId: 'owner_uid',
      name: 'Backdated',
      replyText: 'Hi',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable Owner Mutation on Rule Update',
    operation: 'update',
    path: '/users/owner_uid/rules/rule_1',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: { ownerId: 'other_uid', enabled: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Value Poisoning on Allowed Update Field',
    operation: 'update',
    path: '/users/owner_uid/rules/rule_1',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: { replyText: 'a'.repeat(1500) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Array Exhaustion & Non-String Keyword Injection',
    operation: 'create',
    path: '/users/owner_uid/rules/rule_arr',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: {
      ownerId: 'owner_uid',
      name: 'Overflow',
      keywords: Array.from({ length: 30 }, (_, i) => `kw${i}`),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Immutable Audit Log Tampering',
    operation: 'update',
    path: '/users/owner_uid/replyLogs/log_1',
    auth: { uid: 'owner_uid', emailVerified: true },
    payload: { status: 'replied' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Unauthenticated Catch-All Access',
    operation: 'get',
    path: '/users/owner_uid',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
];
