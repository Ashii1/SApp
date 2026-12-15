# Security Specification — Sheru Auto Reply (Private Edition)

## 1. Data Invariants

1. **Workspace Isolation**: Every document in `/users/{userId}`, `/users/{userId}/rules/{ruleId}`, and `/users/{userId}/replyLogs/{logId}` belongs exclusively to `userId == request.auth.uid`, and `data.ownerId` must always equal both `userId` and `request.auth.uid`.
2. **Verified Identity**: All create, update, and delete operations require `request.auth.token.email_verified == true`.
3. **Parent Gate**: Subcollection documents (`rules` and `replyLogs`) cannot be read or written unless the parent `/users/{userId}` workspace document exists and matches `request.auth.uid`.
4. **Immutability**: `ownerId` and `createdAt` can never be changed after creation. `replyLogs` documents are strictly append-only (updates are forbidden).
5. **Temporal Integrity**: `createdAt` must equal `request.time` on create; `updatedAt` must equal `request.time` on create and update.
6. **Strict Schema & Bounds**: Shadow/unexpected fields are rejected via `hasOnly()`, strings and arrays have explicit size caps, IDs match `^[a-zA-Z0-9_\-]+$`, and enums are strictly validated.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)

1. **Identity Spoofing on Workspace Create**: User A attempts to create `/users/userB` with `ownerId: "userA"` or `ownerId: "userB"`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create `/users/{uid}` or a rule.
3. **Shadow Field Injection on Settings**: Verified owner sends an extra field `isAdmin: true` in `/users/{uid}` update.
4. **Orphaned Subcollection Write**: Verified user attempts to create `/users/{uid}/rules/rule_1` before `/users/{uid}` exists.
5. **Cross-Tenant Rule Read/List**: User A attempts to `get` or `list` `/users/userB/rules`.
6. **ID Poisoning**: Verified owner attempts to create `/users/{uid}/rules/../../evil$$$id` or a 200-character document ID.
7. **Timestamp Forgery**: Verified owner submits a backdated client timestamp for `createdAt` or `updatedAt` instead of `serverTimestamp()`.
8. **Immutable Field Mutation**: Verified owner attempts to change `ownerId` or `createdAt` on an existing rule.
9. **Value Poisoning on Allowed Update Field**: Verified owner updates `replyText` with a boolean or a 2,500-character string exceeding the 1,000-character limit.
10. **Array Exhaustion**: Verified owner creates a rule with 30 keywords (exceeding the 25-item cap) or a non-string keyword element `[123]`.
11. **Audit Log Tampering**: Verified owner attempts to `update` an existing `/users/{uid}/replyLogs/{logId}` entry to alter `status` or `commentText`.
12. **Unauthenticated Catch-All Access**: Unauthenticated request attempts to read or write `/settings/global` or `/users/{uid}`.
