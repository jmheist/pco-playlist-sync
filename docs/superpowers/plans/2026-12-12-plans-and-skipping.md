# Plans playlists and skipping plans: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Spotify playlist from several Planning Center plans ("Plans"), and setlists and songbooks that skip plans
one at a time or by words in the title (per playlist and for every playlist).

**Architecture:**
- **Shared skip rules:** one pure module, `src/shared/planSkip.ts`, decides whether and why a plan is skipped. The sync,
  the routes and the web card all call it.
- **Sync:** `src/server/sync/desired.ts` filters plans through those rules before the existing setlist and songbook
  decisions, and builds Plans playlists from a list of plan ids.
- **Data:** expand-only, in migration `0003`.

**Tech Stack:**
- Node 24, TypeScript strict ESM (server imports use `.js`).
- Fastify 5, Drizzle and better-sqlite3, zod v4.
- React 19 and TanStack Query.
- Vitest (node and jsdom), msw v2, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-12-plans-and-skipping-design.md`

## Global Constraints

- **Planning Center is read-only.** No PCO write, ever. The writeGuard test keeps `planningcenteronline.com` out of
  `src` outside `src/server/pco/`.
- **Never explicit tracks.** The existing guards (`assertNoExplicit`, `resolveSong`) stay in every path.
- **Database changes are expand-only.**
  - New migration `migrations/0003_plans_and_skipping.sql`. Never edit `0001` or `0002`. Keep `schema.ts` in step.
  - Update `compat.json` only if the floor changes. It shouldn't, because everything is additive.
- **One-version rollback stays safe:**
  - `mappings.plan_id` stays filled with the first plan in date order;
  - the kind enum values stay `setlist | songbook | plan`;
  - no new `attention_reason` values.
- **Copy, verbatim:**
  - Kind label: `Plans`.
  - Kind hint: `The songs of one or more plans, such as a special service or a retreat weekend.`
  - Playlist words field label: `Skip plans whose title contains`.
  - Its help text: `Only this playlist. To skip words like 'Funeral' or 'Wedding' in every playlist, add them in Settings.`
  - Settings field label: `Skip plans in every playlist whose title contains`.
  - Its help text: `Applies to every setlist and songbook. To skip words in just one playlist, add them on that playlist's Edit form.`
  - Message when every plan is missing: `None of this playlist's plans are in Planning Center any more.`
- **Limits:**
  - at most 20 plans per Plans playlist;
  - at most 20 skip words per list, each 1 to 50 characters after trimming.
- **Matching:** case-insensitive and accent-insensitive (NFD, strip combining marks, lowercase, no locale rules), as a
  substring of the plan title. A null title never matches.
- **Precedence:**
  - Pin beats any skip.
  - Skip on the pinned plan clears the pin.
  - Pin on a plan skipped one at a time deletes that skip.
- **Commits:**
  - author and committer `Jacob Heisterkamp <jmheist@users.noreply.github.com>`;
  - messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Branch:** `feat/plans-and-skipping` from `dev`. Merging needs Jacob's explicit approval.

## Review Focus

1. **A plan title with accents or different capitals** ("Funérailles", "FUNERAL – Smith") matches the word "funeral" or
   "funerailles". Test it in Task 1.
2. **Skipping the plan a setlist is on right now** moves the setlist to the next unskipped plan on the next sync. If
   nothing is left, it keeps its songs and shows `no_upcoming`. Test it in Task 4.
3. **A Plans playlist after a rollback and re-upgrade,** where `plan_id` is no longer in `plan_ids_json`, follows
   `[plan_id]`. Test it in Task 2 (`planIdsOf`).
4. **Every plan of a Plans playlist deleted in Planning Center** leaves the playlist unchanged, with `sync_error` and
   the verbatim message. Some missing gives `missingPlanCount` and still syncs. Test it in Task 3.
5. **Skip words that are only spaces, or duplicates differing only in capitals,** are dropped or merged when saved
   (`normalizeSkipWords`). Test it in Task 1.

---

### Task 1: Shared skip rules

**Files:**
- Create: `src/shared/planSkip.ts`
- Test: `test/shared/planSkip.test.ts`

**Interfaces:**
- Produces:
  - `MAX_SKIP_WORDS = 20`, `MAX_SKIP_WORD = 50`, `MAX_PLANS = 20`.
  - `foldTitle(s: string): string`: NFD, strip `\p{M}`, lowercase.
  - `normalizeSkipWords(words: string[]): string[]`:
    - trims each word and drops empty ones;
    - dedupes by `foldTitle`, keeping the first spelling and the original order;
    - throws `SkipWordsError` (exported, with `code: 'skip_words_invalid'`) if there are more than 20 words, or any is
      longer than 50.
  - `type SkipReason = { kind: 'plan' } | { kind: 'word'; word: string; scope: 'playlist' | 'all' }`.
  - `interface SkipInput { skippedPlanIds: ReadonlySet<string> | readonly string[]; playlistWords: readonly string[]; globalWords: readonly string[]; pinnedPlanId: string | null }`.
  - `skipReason(plan: { id: string; title: string | null }, input: SkipInput): SkipReason | null`. Order:
    1. pinned → null;
    2. one-plan skip → `{kind:'plan'}`;
    3. first matching playlist word → scope `'playlist'`;
    4. first matching global word → scope `'all'`.
  - `withoutSkipped<T extends { id: string; title: string | null }>(plans: T[], input: SkipInput): T[]`.

- [ ] **Step 1: Write the failing tests** in `test/shared/planSkip.test.ts`:
  - `skipReason({id:'1',title:'Funérailles – Smith'}, {…globalWords:['FUNERAILLES']})` gives
    `{kind:'word', word:'FUNERAILLES', scope:'all'}`.
  - The word `funeral` matches the title `'FUNERAL – J. Smith'`.
  - A null title gives null.
  - A pinned plan with a one-plan skip and a matching word gives null.
  - With both a playlist word and a global word matching, scope is `'playlist'`.
  - `normalizeSkipWords(['  ', 'Wedding', 'wedding ', 'Funeral'])` gives `['Wedding','Funeral']`.
  - 21 words throws `skip_words_invalid`, and so does a 51-character word.
  - `withoutSkipped` keeps the plans' order.
- [ ] **Step 2:** Run `npx vitest run test/shared/planSkip.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `src/shared/planSkip.ts`. It imports nothing outside `src/shared`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(playlists): shared rules for skipping plans`.

### Task 2: Data — migration, schema, setting, plan-id helper

**Files:**
- Create: `migrations/0003_plans_and_skipping.sql`
- Modify: `src/server/db/schema.ts`, `src/server/settings/*` (the `SETTING_SCHEMAS` file),
  `src/server/routes/settings.ts` (`EDITABLE`), `src/shared/types.ts` (audit actions)
- Create: `src/server/mappings/planIds.ts`
- Test: `test/server/db/migrate.test.ts` (extend), `test/server/mappings/planIds.test.ts`, `test/server/settings.test.ts` (extend)

**Interfaces:**
- **Migration 0003:**
  - `ALTER TABLE mappings ADD plan_ids_json text;`
  - `ALTER TABLE mappings ADD skip_words_json text;`
  - `CREATE TABLE mapping_skip (mapping_id text NOT NULL REFERENCES mappings(id) ON DELETE CASCADE, plan_id text NOT NULL, skipped_by text REFERENCES users(id) ON DELETE SET NULL, skipped_at integer NOT NULL, PRIMARY KEY (mapping_id, plan_id));`
  - Statements are separated with `--> statement-breakpoint`.
- **Drizzle:**
  - `mappings.planIdsJson: text('plan_ids_json')`
  - `mappings.skipWordsJson: text('skip_words_json')`
  - `mappingSkip` table, matching the SQL above.
- **Setting:** `skipWords: z.array(z.string()).max(MAX_SKIP_WORDS)`, default `[]`, added to `EDITABLE`. The PATCH
  handler passes the value through `normalizeSkipWords`. A `SkipWordsError` becomes ApiError 400 `skip_words_invalid`.
- **Audit actions:** `'plan.skipped'`, `'plan.unskipped'`.
- **`planIdsOf(m: Pick<MappingRow,'type'|'planId'|'planIdsJson'>): string[]`:**
  - not a plan playlist → `[]`;
  - a parsed list that contains `m.planId` → that list;
  - otherwise (null, unreadable, or stale after a rollback) → `m.planId ? [m.planId] : []`.
- **`skipWordsOf(m): string[]`:** the parsed `skipWordsJson`, or `[]`.
- **`skippedPlanIdsOf(db, mappingId): Set<string>`.**

- [ ] **Step 1: Write the failing tests:**
  - `planIdsOf` covers the stale case: `{type:'plan', planId:'9', planIdsJson:'["1","2"]'}` gives `['9']`.
  - The migrate test shows a schema-2 database migrates to 3, and `mapping_skip` cascades when its mapping is deleted.
  - The settings test shows PATCH `{skipWords:['  Funeral ','funeral']}` stores `['Funeral']`, and 21 words gives 400
    `skip_words_invalid`.
- [ ] **Step 2:** Run those test files. Expected: FAIL.
- [ ] **Step 3:** Implement. Then run `npm run typecheck` and the compat check (`npx tsx scripts/check-compat.ts`, or the
  npm script that wraps it).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(db): store plan lists, skip words and skipped plans`.

### Task 3: Sync — Plans playlists from several plans

**Files:**
- Modify: `src/server/planning/planPlaylist.ts`, `src/server/sync/desired.ts` (`planPlaylist`), `src/server/sync/runner.ts`
- Test: `test/server/planning/planPlaylist.test.ts`, `test/server/sync/runner.test.ts`

**Interfaces:**
- **`decidePlansPlaylist(plans: PlanSummary[], now: Date): PlanPlaylistDecision`:**
  - an empty list → `keep_empty`;
  - `now >= max(lastTimeEnd)` → `freeze`;
  - every `songCount === 0` → `keep_empty`;
  - otherwise → `sync`.
  - Keep `decidePlanPlaylist(plan, now)` as `decidePlansPlaylist([plan], now)`.
- **`desired.ts` `planPlaylist`:**
  - Ids come from `planIdsOf(m)`, and each plan is fetched with `pco.getPlan`.
  - A PCO not-found for a plan counts it as missing (use the client's existing not-found error type). Other errors
    propagate.
  - Sort the found plans by `firstTimeStart`, then id.
  - All missing: throw an `Error` with the verbatim message. The runner already maps unknown errors to `sync_error`.
  - Songs: concatenate each plan's resolved tracks in that order, repeats kept, sharing one `memoResolver`.
  - The `Desired` success gets `planIds` (sorted) and `plan: ref(first)`, plus a new optional field
    `missingPlanCount: number`.
- **`runner.ts`:** stores `currentPlanId = d.planIds[0]`, the first in date order (already the case). There is no new
  column: the mapping view computes `missingPlanCount` live (Task 5).

- [ ] **Step 1: Write the failing tests:**
  - Decision: two plans with the first ended and the second not → `sync`; both ended → `freeze`.
  - Runner, with the msw PCO mock: a Plans playlist of `p2` (Dec 20) and `p1` (Dec 13) puts p1's tracks then p2's,
    repeats kept, and renders the name `{plan-title}` from p1.
  - One plan deleted: still syncs. Both deleted: `needs_attention` / `sync_error`, the run item error equals the
    verbatim message, and the Spotify playlist is unchanged.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run all of `test/server/sync` and `test/server/planning`.
- [ ] **Step 5:** Commit: `feat(sync): build a Plans playlist from several plans`.

### Task 4: Sync — skipping plans in setlists and songbooks

**Files:**
- Modify: `src/server/sync/desired.ts` (`setlist`, `songbook`), plus a small `skipInputFor(ctx, m)` helper in
  `src/server/mappings/planIds.ts`
- Test: `test/server/sync/runner.test.ts` (new `describe('skipping plans')`)

**Interfaces:**
- `skipInputFor(ctx: { db; settings }, m: MappingRow): SkipInput` reads from:
  - `skippedPlanIdsOf`, `skipWordsOf(m)`;
  - `settings.get('skipWords')`;
  - `m.pinnedPlanId`.
- **Setlist:**
  - `plans = withoutSkipped(listed, input)` runs **before** working out `earliest` and calling `decideSetlist`.
  - A stored `mappingPlanChoice` whose `chosenPlanId` is no longer in `plans` counts as no choice.
  - `decideSetlist` itself is unchanged.
- **Songbook:** `withoutSkipped` is applied to the output of `songbookPlans(...)`.

- [ ] **Step 1: Write the failing tests:**
  - A setlist on `p1` ("Member's Event", Dec 13) with global word `member's` moves to `p2` on the next sync.
  - The same setlist pinned to `p1` stays on p1.
  - A one-plan skip of the only upcoming plan keeps its tracks, with `attentionReason 'no_upcoming'`.
  - Two plans on one day with one skipped: no `choose_plan`, the other plan is used.
  - A songbook with a "Funeral – Smith" plan in its window, and the playlist word `funeral`, leaves that plan's
    tracks out.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(sync): setlists and songbooks skip plans`.

### Task 5: Routes

**Files:**
- Modify: `src/server/routes/mappings.ts`, `src/server/routes/review.ts` (`liveSong`), `src/server/routes/settings.ts`
- Test: `test/server/routes/mappingPlans.test.ts` (new), `test/server/routes/review.test.ts`, `test/server/routes/settings.test.ts`

**Interfaces:**
- **`createSchema`:**
  - adds `planIds: z.array(pcoId).min(1).max(MAX_PLANS).optional()`;
  - a plan playlist needs `planIds` or `planId`, and `planId` alone means `[planId]`;
  - both fields are refused for other kinds (`plan_only_for_plan`);
  - each id is checked with `pcoLookup(getPlan)` (`unknown_plan`).
- **Storing a Plans playlist:**
  - `planIdsJson` holds the ids deduped, in chosen order;
  - `planId` holds the earliest plan by `firstTimeStart`.
- **`patchSchema`:**
  - adds `planIds` (same rules) and `skipWords: z.array(z.string()).max(MAX_SKIP_WORDS)`;
  - `skipWords` is refused for kind `plan` (400 `skip_not_for_plans`) and normalized with `normalizeSkipWords`;
  - an empty list stores null.
  - The existing `planId` patch maps to `planIds: [planId]`.
  - A service type change on a Plans playlist needs `planIds` (or `planId`), all from the new type
    (`plan_required` / `unknown_plan`).
  - Changing `planIds` keeps today's reset of attention state and re-syncs.
- **Skip routes:**
  - `POST /api/mappings/:id/skip {planId}`:
    - for setlists and songbooks only (otherwise 400 `skip_not_for_plans`);
    - upserts the `mapping_skip` row;
    - if `planId === m.pinnedPlanId`, sets `pinnedPlanId = null`;
    - audits `plan.skipped`, re-syncs, and returns `{ mapping, sync }`.
  - `DELETE /api/mappings/:id/skip/:planId`: deletes the row, audits `plan.unskipped`, re-syncs, and returns
    `{ mapping, sync }`.
  - The plan id isn't checked against PCO, which is fine for a skip.
- **Pin route:** pinning a plan deletes its `mapping_skip` row.
- **`view()` adds:**
  - `planIds: planIdsOf(m)`;
  - `plans: {id,title,date}[]` for Plans playlists, from `getPlan` per id via `names`/`liveNames`, with missing ones
    omitted;
  - `missingPlanCount`;
  - `skipWords: skipWordsOf(m)`;
  - `skippedPlanIds: [...skippedPlanIdsOf]`.
  - Keep `planId` and `planTitle` (the first plan) for older clients.
- **`currentNamePlan(m)`:** for a Plans playlist, the earliest found plan. For a setlist, the next plan after
  `withoutSkipped`.
- **`review.ts` `liveSong`:**
  - a Plans playlist uses all of `planIdsOf(m)`;
  - a songbook's window goes through `withoutSkipped(…, skipInputFor(...))`;
  - a setlist still uses `currentPlanId`.
- **Settings PATCH:** when `skipWords` changed, start `syncAll(s.syncCtx(), triggerFor(req), req.actor!)` (import `triggerFor` from `routes/sync.ts`)
  without awaiting it, the same way `routes/sync.ts` starts it, and log any error. Return straight away.

- [ ] **Step 1: Write the failing tests** in `mappingPlans.test.ts`:
  - creating with `planIds:['p2','p1']` stores `planId` `p1` and `planIdsJson` `["p2","p1"]`;
  - 21 plans gives 400;
  - `skipWords` on a Plans playlist gives `skip_not_for_plans`;
  - skip then un-skip, with audit rows and a re-sync each time;
  - skipping the pinned plan clears the pin;
  - pinning a skipped plan removes the skip;
  - the view shows `skippedPlanIds`, `skipWords`, `plans` and `missingPlanCount`.

  In the review test, a songbook skip word keeps a skipped plan's song out of the live lookup. In the settings test,
  changing `skipWords` starts a sync without waiting: the response returns before the sync completes, and the sync
  runs.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run all of `test/server`.
- [ ] **Step 5:** Commit: `feat(api): plan lists, skip routes and skip words`.

### Task 6: Web — Plans checklist

**Files:**
- Modify: `src/web/api.ts`, `src/web/mappingText.ts`, `src/web/components/MappingForm.tsx`, `src/web/pages/Playlists.tsx`
  (`EditMapping`, `duplicateOf`, the card), `src/web/pages/Setup.tsx` (`TYPE_LABEL`)
- Create: `src/web/components/PlanChecklist.tsx`
- Test: `test/web/PlanChecklist.test.tsx`, `test/web/MappingForm.test.tsx`, `test/web/Playlists.test.tsx`, `test/web/fixtures.ts`

**Interfaces:**
- **`api.ts`:**
  - `Mapping` gains `planIds: string[]`, `plans: PlanRefLite[] | null`, `missingPlanCount: number`,
    `skipWords: string[]` and `skippedPlanIds: string[]`;
  - `CreateMapping` and `UpdateMapping` gain `planIds?: string[]`, and `UpdateMapping` gains `skipWords?: string[]`;
  - new calls: `skipPlan(id, planId)` and `unskipPlan(id, planId)`.
- **`PlanChecklist({ id, serviceTypeId, value: string[], onChange, keepIds?: string[] })`:**
  - queries plans from 28 days ago to 90 days ahead;
  - plans in `keepIds` but outside that range still show, labelled from `Mapping.plans`;
  - checkbox list in date order, using the existing `planLabel`;
  - stops at 20, showing `You can choose up to 20 plans.`;
  - a group label: `Plans`.
- The kind label and hint are verbatim, from Global Constraints. `TYPE_LABELS.plan` and Setup's `TYPE_LABEL.plan` become
  `Plans`.
- `MappingForm` sends `planIds`. `EditMapping` replaces the plan select with `PlanChecklist` and sends `planIds` when
  changed. `duplicateOf` copies `planIds`.
- **Card for Plans playlists:**
  - lists the chosen plans (`planRefLabel`);
  - when `missingPlanCount > 0`, shows `1 plan is no longer in Planning Center` / `N plans are no longer in Planning Center`.

- [ ] **Step 1: Write the failing web tests:**
  - choosing two plans in the add form posts `planIds` in the order clicked;
  - the edit form preselects the `planIds` and sends only changes;
  - the card lists the plans and the missing note;
  - the 21st checkbox is disabled.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): choose several plans for a Plans playlist`.

### Task 7: Web — skipping on the card, the Edit form and Settings

**Files:**
- Create: `src/web/components/PlanList.tsx`, `src/web/components/SkipWordsField.tsx`
- Modify: `src/web/pages/Playlists.tsx` (the card: setlists and songbooks), `src/web/pages/Settings.tsx`, `src/web/styles.css`
- Test: `test/web/PlanList.test.tsx`, `test/web/Playlists.test.tsx`, `test/web/Settings.test.tsx`

**Interfaces:**
- **`PlanList({ m: Mapping, globalWords: string[] })`:**
  - **Rows:**
    - a setlist shows its next 6 upcoming plans;
    - a songbook shows every plan in its window (`from = now − weeksBack·7d`, `to = now + weeksAhead·7d`), past and
      future, in date order.
  - **Status per row**, from `skipReason` with the mapping's data:
    - `Next` (setlist: the first unskipped plan), or `Pinned`;
    - a one-plan skip: `Skipped` plus an **Un-skip** button (aria-label `Un-skip <plan label>`);
    - a word skip: `Skipped: title contains '<word>' (this playlist)`, linking to the Edit form, or
      `(all playlists)`, linking to `/settings#skip-words`. There is no button.
    - not skipped: a **Skip** button (aria-label `Skip <plan label>`).
  - When a setlist's earliest upcoming plan is skipped, the list's heading note says
    `Skipping <plan label>, so this setlist follows <next plan label>.`
  - The Settings query supplies `globalWords` (`['settings']`, already cached by the app).
- **`SkipWordsField({ id, label, help, value: string[], onChange })`:** one text input. Commas or Enter add a word,
  each word shows as a removable chip, and the help line sits under it, linked with `aria-describedby`.
  - Used in `EditMapping` for setlists and songbooks, with the playlist label and help verbatim.
  - Used in Settings with `id="skip-words"` and the Settings label and help verbatim. It saves through the existing
    settings form.
- `PinControl` stays as it is. Pinned rows show `Pinned` in `PlanList`.

- [ ] **Step 1: Write the failing web tests:**
  - Skip posts to `/skip` and Un-skip sends `DELETE`.
  - A word-skipped row shows `Skipped: title contains 'Funeral' (all playlists)` with no button.
  - A songbook lists a past plan.
  - Both help texts render verbatim.
  - The Settings save sends `skipWords`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): skip plans from the card, the edit form and Settings`.

### Task 8: Docs, end-to-end and full verification

**Files:**
- Modify: `README.md` (the playlist kinds paragraph, and a skipping paragraph), `docs/upgrade-rollback.md` (one line:
  rolling back to the previous release makes a Plans playlist follow only its first plan, and ignores skips until
  upgrading again), `e2e/` setup spec (the kind label `Plans`), `scripts/docs/screenshots.spec.ts` (label only)
- Regenerate: `npm run docs:screenshots`. Keep only the images that changed because of this work.

- [ ] **Step 1:** Update the docs and e2e.
- [ ] **Step 2:** Run `npm run lint && npm run typecheck && npm test && npm run e2e`. Expected: all pass.
- [ ] **Step 3:** Run `npm run docs:screenshots` and check the changed images visually.
- [ ] **Step 4:** Commit: `docs: Plans playlists and skipping plans`.
- [ ] **Step 5:** Push the branch and open a PR into `dev` that ends with the Claude Code attribution line. Watch CI,
  then **ask Jacob before merging**.

### Task 9: Install and setup docs a non-technical worship leader can follow

Added at Jacob's request on 2026-12-12. Docs only, in the same pull request.

**Audience:** a worship leader who isn't comfortable with computers. Plain words. One action per numbered step, saying
what they'll see. No unexplained jargon: say "Terminal (an app already on your Mac, in Applications → Utilities)",
and don't assume they know what Docker is.

**Files:**
- Modify: `README.md` (What you need, Quick start), `docs/install-mac.md`, `docs/setup-pco.md`, `docs/setup-spotify.md`
- Modify only if they read the same way: `docs/upgrade-rollback.md` (the update command section)

**Required changes:**
- **Docker link:** in README and `docs/install-mac.md`, link Docker Desktop (`https://www.docker.com/products/docker-desktop/`)
  wherever OrbStack is linked. Say which to pick: either works; OrbStack is lighter, and Docker Desktop is the
  better-known one.
- **Which Mac:**
  - State plainly that the app should run on a Mac that is normally on and connected, such as an office Mac or a Mac
    mini at church, because playlists only update while it's running.
  - Give the steps to stop it sleeping: System Settings → Energy (or Battery → Options on a laptop) → turn on
    "Prevent automatic sleeping when the display is off".
  - Say that the Docker app must be set to open at login, and how.
- **Mac install section:**
  - Rewrite as a numbered beginner path: install Docker, open it once, open Terminal, paste the command, press Return,
    wait for the browser to open, then follow the setup wizard.
  - Say what success looks like at each step, and what to do if something goes wrong (a short "If something goes
    wrong" list for: Docker not running, port already in use, the browser not opening).
  - Move the options table and "by hand" route under a heading such as "For technical users".
- **Proxmox:** keep it, but label it in README as the option for people who already run a home server.
- **Setup guides** (`setup-pco.md`, `setup-spotify.md`): check that each step is plain and says what to click and what
  you'll see. Fix wording only where it would trip up a non-technical reader. The steps were rewritten recently, so
  keep them accurate to the current screens.
- **Accuracy:** keep every command exactly as it is in the current docs (including the pre-0.1.0 beta command). Don't
  invent screens, buttons or menu names you can't verify. Where unsure, describe them generically.

- [ ] **Step 1:** Rewrite the docs as above.
- [ ] **Step 2:** Run `npm run lint`. If it covers markdown, check that links resolve, and that every command block is
  identical to the one before.
- [ ] **Step 3:** Commit: `docs: install and setup a non-technical person can follow`.
