# StudyAI Security Specification (Phase 0 TDD)

## 1. Data Invariants
- Every document lives inside `/users/{userId}` and belongs strictly to the authenticated student whose `request.auth.uid == userId`.
- Document PII (`email`, `displayName`, profile preferences) is readable and writable ONLY by the owning user.
- Document IDs match `^[a-zA-Z0-9_\-]+$` and are bounded to 128 characters.
- Required keys, allowed keys (`hasAll` + `hasOnly`), field types, string lengths, list sizes, and server timestamps (`request.time`) are validated on every create and update.
- Owner fields (`uid` / `ownerId`) and `createdAt` are immutable after creation.
- Completed quiz records (`status == 'completed'`) are terminally locked and cannot be altered afterward.
- `allow list` queries evaluate path ownership (`isOwner(userId)`) and `resource.data.ownerId == request.auth.uid` so cross-tenant scraping is impossible.
- Every write requires `request.auth != null && request.auth.token.email_verified == true`.

## 2. Adversarial Test Matrix ("Dirty Dozen")
1. Unauthenticated read of `/users/alice/materials/m1` -> DENIED.
2. Cross-tenant read of `/users/alice/materials/m1` by `bob` -> DENIED.
3. Cross-tenant create under `/users/alice/flashcards/f1` by `bob` -> DENIED.
4. Owner spoofing (`ownerId: 'alice'` inside `bob`'s collection) -> DENIED.
5. Unverified email write (`email_verified: false`) -> DENIED.
6. Shadow field injection (`isAdmin: true` on `/users/alice`) -> DENIED.
7. Oversized ID poisoning (`id` > 128 chars or containing spaces/symbols) -> DENIED.
8. Oversized text injection (`title` > 200 chars or `text` > limit) -> DENIED.
9. Array exhaustion (`chunks` embedding > 1024 elements or `chapters` > 100 items) -> DENIED.
10. Timestamp spoofing (`createdAt` != `request.time`) -> DENIED.
11. Immutable field tampering (changing `ownerId` or `createdAt` on update) -> DENIED.
12. Terminal state tampering (editing a `completed` quiz score after submission) -> DENIED.
