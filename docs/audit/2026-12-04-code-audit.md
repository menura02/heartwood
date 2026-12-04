[English](2026-12-04-code-audit.md) | [Türkçe](2026-12-04-code-audit.tr.md)

# Code audit and fixes, 2026-12-04

This report covers a full audit of the terminal client in `terminal/`, the order chosen for the fixes, what each fix changed, and why.

## Scope and assumed load

Heartwood is a terminal client for end-to-end encrypted text chat between two people on the same Matrix homeserver. The audit assumed one person per process, a few rooms, and a live chat that polls the server about every 1.5 seconds. The homeserver and other accounts on it were treated as untrusted, as the code already does.

The audit read all of `terminal/src`, the unit tests, the integration worker, the CI and release workflows, and the native binding install script. It skimmed the Python harnesses in `integration/`, `lab/` and `ci/` and did not review the localization catalogs line by line or the Matrix SDK and Synapse themselves.

## Findings

| # | Group | Finding | Location |
| --- | --- | --- | --- |
| 1 | Must fix | A flood of invites can lock an account out permanently | `src/client.ts` sync loop, `src/profile.ts` 1 MiB limit |
| 2 | Should fix | The sender trust check for decrypted messages has no unit test | `src/client.ts` `decode()` |
| 3 | Should fix | `/conversations` reports network and session errors as unavailable rooms | `src/client.ts` `conversations()` |
| 4 | Nice to have | `history()` and `status()` exist only for the integration worker | `src/client.ts` |
| 5 | Nice to have | The display deduplication rule is written twice | `src/chat-feed.ts`, `src/chat-session.ts` |
| 6 | Nice to have | The missing-path `lstat` helper and a record type guard are copied | `src/profile.ts`, `src/profile-lock.ts` |
| 7 | Nice to have | A pass-through method and a repeated check | `src/live-timeline.ts`, `src/history.ts` |

## Order and reasons

1. **Finding 1 first.** It is the only security problem with a concrete failure and no recovery inside the app. Any other account on the server can trigger it.
2. **Finding 2 next.** It protects the most important read-side security rule before any other code in `client.ts` changes, so later edits run with that safety net.
3. **Finding 3.** It is a small behavior fix in the same file and reuses a rule the code already applies elsewhere.
4. **Findings 4 to 7 last.** They change no behavior. They run after the tests from 1 to 3 exist, so a mistake in a cleanup is caught.

## What was fixed and why

### 1. Invite flood lockout

- **Problem:** Each sync stored every valid pending invite in `profile.json`, without a limit. The profile refuses to save above 1 MiB. Around 15,000 invites from another account would make every save fail. The sync cursor then never advanced, every restart replayed the same invites, and `/reject` and `/block` could not run because they need a working sync or save.
- **Fix:** The client keeps at most 64 stored invites (`maxStoredInvites`). The second audit replaced this limit, because it could lose a real invite. See [Second audit](#second-audit).

### 2. Sender trust check

- **Problem:** `decode()` shows a message only when the sender user, device, both public keys, and an empty forwarding chain match the pinned device. No test failed when one of these comparisons was removed.
- **Fix:** The comparison moved unchanged into the pure function `trustedSender()` in `src/policy.ts`. `decode()` calls it.
- **Test:** A table test in `test/policy.test.ts` covers the wrong user, missing user, wrong device, wrong Curve25519 key, wrong or missing Ed25519 key, forwarded keys, and a missing pin. The test fails when the forwarding check is removed.

### 3. Hidden errors in `/conversations`

- **Problem:** Every error while checking a room was counted as an unavailable room. A dropped connection or an expired session therefore appeared as a list of broken rooms.
- **Fix:** `conversations()` now uses the same rule as `onboardingStep()`, through the shared `roomHidden()` helper. Policy failures and rooms that hide their state (HTTP 403 or 404) are counted. Transport failures, invalid sessions and other errors are reported. The test showed that `MatrixTransportFailure` is a subclass of `HeartwoodError`, so it is excluded explicitly.
- **Test:** A new unit test checks that a policy failure and a 403 are counted, while a transport failure and a 401 are reported.

### 4. Test-only client methods

- **Fix:** `Heartwood.history()` and `Heartwood.status()` were removed. The integration worker now uses `historyPage()` and the `conversations()` entry for the room.
- **Why:** The application never called them. They were public API that had to be read and kept consistent.

### 5. Duplicate deduplication rule

- **Fix:** `ChatFeed` takes its size limit as a constructor argument and gained `clear()`. `ChatSession` uses `new ChatFeed(2048)` and keeps only its search code.
- **Why:** The same display rule lived in two places with different limits, so a fix to one could miss the other.

### 6. Copied helpers

- **Fix:** `statIfPresent()` is exported from `src/profile-lock.ts` and used for the lock files, the profile root and the profile files. `src/profile.ts` uses `isRecord()` from `src/matrix-response.ts` instead of its own copy.
- **Why:** One helper for one rule.

### 7. Small leftovers

- **Fix:** `LiveTimeline.initial()` was removed and callers use `show()`. `isHistoryCursor()` no longer repeats the well-formed check that `isToken()` already performs.

## Verification

- Type check and unit tests: 121 passed, 0 failed (`node ci/verify.ts`).
- Documentation pairs and links: passed (`node ci/check-docs.ts`).
- Release packaging tests: passed (`python -B ci/test_release.py`).
- Synapse integration through the WSL lab: passed (`node integration/run-local.ts`).
- Real Windows ConPTY test: passed (`node integration/run-pty.ts`).
- Linux PTY tests and the automated demo were not run locally. CI runs them.

## Remaining limits after the first audit

This section was corrected during the second audit. The first edition said that ignored invites appear once older ones are rejected. That was wrong: the server sends each invite once, so an ignored invite was lost.

- The first sync after a login has no filter and is capped at 16 MiB. See finding 2 of the second audit.
- A `/verify` code pasted with trailing whitespace is rejected. A test requires this, so it is a decision, not a defect.

## Second audit

A second audit of the working tree, including the fixes above, found four items.

| # | Group | Finding | Result |
| --- | --- | --- | --- |
| 1 | Must fix | The 64-invite limit loses a real invite that arrives after a flood | Fixed |
| 2 | Should fix | A fresh login fails with a generic error when the first sync exceeds 16 MiB | Fixed |
| 3 | Should fix | `lab/registration-token.ts` is shipped but no user flow runs it | Fixed |
| 4 | Nice to have | An empty `HEARTWOOD_LANG` stops the client | Not changed: a test requires this behavior |

### Order and reasons

1. **Finding 1 first.** It is a regression from the first audit and can permanently hide the real peer's invite.
2. **Finding 2 next.** It concerns the same sync path and gives a stuck user a way forward.
3. **Finding 3.** It deletes code and changes no behavior.
4. **Finding 4 last.** It was the smallest item.

### 1. Lost invites after a flood

- **Problem:** The server sends an invite only once. With 64 stored spam invites, the real peer's later invite was skipped, never sent again, and could not be accepted.
- **Fix:** The client stores at most 4 invites per sender (`maxInvitesPerSender`) and 1,024 in total (`maxStoredInvites`). One flooding account can no longer crowd out other senders. 1,024 entries stay far below the 1 MiB profile limit.
- **Test:** The unit test now sends a 100-invite flood from one account, then the real invite in a later sync, then 1,200 invites from 400 accounts. It checks the per-sender limit, that the real invite is stored, the total limit and the stored size. The test fails when the per-sender limit is removed.
- **Remaining limit:** At least 256 distinct flooding accounts can still fill the total limit.

### 2. Oversized first sync

- **Problem:** The first sync of a new profile returns every pending invite at once. With about 8,000 invites it exceeds 16 MiB, and the user saw only a generic size error.
- **Fix:** When the first sync exceeds the limit, the client reports the new failure `firstSyncTooLarge`. It names the likely cause and the way out: reject the invites with another Matrix client. The text is in English and Turkish. Later syncs keep the generic error.
- **Test:** A unit test checks both cases.
- **Remaining limit:** The size itself is unchanged. Reducing it needs a sync filter.

### 3. Unused lab script

- **Problem:** `lab/registration-token.ts` needed an admin token that no documented step provides. The lab creates its own token internally. The script still shipped in every release archive.
- **Fix:** The script, its two failure messages in both languages, and its release package entry were removed. Its only test checked that an invalid language is reported without echoing the given value. That check now runs against `lab/run.ts`.
- **Correction:** The second audit said no test ran this script. `test/lab.test.ts` did.

### 4. Empty `HEARTWOOD_LANG`

- **Result:** Not changed. `test/locale.test.ts` requires an empty value to fail, and the README says the variable accepts `en` or `tr`. This is a decision, not a defect.

### Verification

- Type check and unit tests: 122 passed, 0 failed.
- Documentation pairs and links, and release packaging tests: passed.
- Synapse integration through the WSL lab and the real Windows ConPTY test: passed.
- Linux PTY tests and the automated demo were not run locally. CI runs them.
