# Plans playlists and skipping plans: design

Status: for approval, 2026-12-12. Reviewed by a fresh reader; their questions are settled below.

## Why

Two gaps came up while using the app with real Cornerstone data.

1. **A retreat weekend is several plans.** In Events, "Session 1" to "Session 4" are four plans over one weekend. Jacob
   wants one Spotify playlist with the songs of all four. Today a plan playlist follows exactly one plan.
2. **Some plans shouldn't count.** A setlist following Events would play a Member's Event or Night of Prayer that isn't
   a worship set. A songbook would fill up with one-off songs from a funeral or a wedding. Jacob wants to tell a
   playlist to ignore those plans, either one at a time or by words in the plan's title, and wants words such as
   "Funeral" and "Wedding" set once for every playlist.

## Goals

- **Plans playlists:** one playlist from one or more plans of a service type.
- **Skipping:** setlists and songbooks can skip plans in three ways:
  - one plan at a time;
  - by words in the title, set on the playlist;
  - by words in the title, set once in Settings for every playlist.
- Make it obvious on each playlist which plans are skipped and why.
- Help text on both word fields saying the other one exists.

## Non-goals

- Changing anything in Planning Center. It stays read-only, as everywhere in the app.
- Plans from more than one service type in one playlist.
- Skipping on Plans playlists: you choose their plans yourself.
- Wildcards, regular expressions or whole-word matching for skip words.
- An "include anyway" override for a plan matched by a skip word. To include it, change the words or pin it.

## Anti-goals (a failure even if it works)

- A setlist or songbook that silently ignores a plan the admin can't see is being ignored.
- Existing One plan playlists changing behaviour or needing to be set up again.
- A rollback to the previous release breaking the database or losing playlists.
- Explicit tracks reaching any playlist. The existing explicit-track guard applies unchanged.

## Approaches considered

- **A new fourth kind, "Multi-plan", next to One plan.** It would be clearer that it's new, but it doubles up on One plan:
  one plan is just a list of length one, and the admin would have to choose between two near-identical kinds.
- **Extend One plan to "Plans" (chosen).** Existing One plan playlists become Plans playlists with one plan and behave
  exactly as before. There's one concept to learn, and no change to the kind values stored in the database.
- **Skipping, by single plan only:** rejected. Funerals and weddings turn up at short notice and keep coming back, so
  they need a rule.
- **Skip words, per playlist only or in Settings only:** rejected. Jacob chose both, so words can be shared and also
  differ per playlist (for example, a setlist skipping "Member's" while a songbook keeps it).

## Decided behaviour

### Plans playlists

- In the add and edit forms, the kind **One plan** is now **Plans**: "The songs of one or more plans, such as a special
  service or a retreat weekend."
- The admin picks one or more plans (at most 20) from the chosen service type, using a checklist rather than the
  current single select.
  - The list shows upcoming plans and plans from the past 4 weeks, so a retreat can still be built just after it.
  - Plans already on the playlist always appear, even if they're older than that.
- **Songs:** plans in date order (first service start, then id). Each plan's songs keep Planning Center order, and
  repeats are kept, as a single plan does today.
- **Updates:** the playlist updates until the last chosen plan's last service has ended, then freezes, as today. Plans
  that have already ended still contribute their songs until then.
- **Plans with no songs** add nothing. If no chosen plan has a song that resolves to a clean track, the playlist waits
  (`waiting_for_songs`), as a single plan does today.
- **A chosen plan missing from Planning Center** (deleted, or gone from the service type) is left out. The card says
  "1 plan is no longer in Planning Center", and the playlist syncs from the rest. If every plan is missing, the
  playlist needs attention, as today.
- **Name placeholders** `{plan-title}` and `{plan-date}` come from the first plan in date order.
- **Editing:** plans can be added or removed at any time, and saving re-syncs. Changing the service type needs at
  least one plan from the new type (this replaces today's `plan_required` rule).
- **Duplicate:** copies all the chosen plans.

### Skipping (setlists and songbooks only)

A skipped plan is treated as though it weren't in Planning Center:
- A setlist moves straight past it to the next plan.
- If a skipped plan is on a setlist right now, the next sync moves the setlist on.
- A songbook leaves its songs out.

**Skipped plans are removed before the same-day check.** If one of two plans on the same day is skipped, there is no
same-day choice to make.

There are three ways a plan is skipped:

1. **Skip one plan.** A Skip button next to a plan in the playlist's upcoming plans, and Un-skip to undo it.
2. **Playlist words.** On the playlist's Edit form: **Skip plans whose title contains**. Help text: "Only this
   playlist. To skip words like 'Funeral' or 'Wedding' in every playlist, add them in Settings."
3. **Words for every playlist.** In Settings: **Skip plans in every playlist whose title contains**. Help text:
   "Applies to every setlist and songbook. To skip words in just one playlist, add them on that playlist's Edit form."

**Word matching:**
- A plan is skipped if its title contains the word anywhere, ignoring capitals and accents. For example, "funeral"
  matches "Funeral – J. Smith".
- Words are trimmed, and empty words are ignored.
- A plan with no title never matches.
- At most 20 words per list, each 1 to 50 characters.

**Pinning:**
- **Pin wins:** a pinned plan plays even if one of its title's words is on a skip list.
- Pressing Skip on the pinned plan clears the pin, because the later action wins.

**What the card shows (setlists and songbooks):**
- A plan list with each plan's status: next, pinned, or skipped and why.
  - A setlist lists its **Upcoming plans** (about 6).
  - A songbook lists **every plan in its window, past and future**, because past plans feed it too. That is how last
    week's funeral can be seen and skipped. *(My call.)*
- A plan skipped one at a time shows "Skipped" and an **Un-skip** button.
- A plan skipped by words shows "Skipped: title contains 'Funeral' (all playlists)" or "(this playlist)", with a link
  to where those words are set. It has no Un-skip button.
- When the setlist moved past a skipped plan, the line that explains what the setlist follows says so.

**Saving:**
- Adding or removing a skip, or changing the words on a playlist, re-syncs that playlist.
- Changing the words in Settings re-syncs every setlist and songbook.

**Audit:** plan skip and un-skip, playlist word changes (in `mapping.updated`) and Settings word changes are all
recorded.

## Calls made after review (Claude's, for Jacob to check)

1. **Songbook cards list every plan in the window**, past and future, so any plan feeding the songbook can be seen and
   skipped (see above).
2. **Pinning a plan that was skipped one at a time removes that skip.** The later action wins either way: Skip clears a
   pin, and Pin clears a skip. `skipReason` never reports a pinned plan as skipped.
3. **Every reader uses the same plan set and skip filtering as the sync.** This covers the review queue
   (`routes/review.ts`), the name preview (`currentNamePlan`) and the card. Skipped plans' songs don't reach the review
   queue. For a Plans playlist, `currentPlanId` is the first plan in date order.
4. **A setlist with nothing left after skipping** keeps its current songs and shows `no_upcoming`, as when a service
   type has no upcoming plans. A stored same-day choice that points at a now-skipped plan is ignored.
5. **Changing words in Settings** saves, returns at once, and starts a sync of every setlist and songbook in the
   background, using the existing sync-all path.
6. **After a rollback and re-upgrade,** `plan_ids_json` is used when it contains `plan_id`. Otherwise the older release
   changed the plan, and `[plan_id]` wins. Skip data the older release ignores is kept and applies again after
   upgrading.
7. **All chosen plans missing** uses the existing `sync_error` reason, with the message "None of this playlist's plans
   are in Planning Center any more." There's no new reason value, so rollback stays safe. `missingPlanCount` is
   reported for every Plans playlist, including those with one plan.
8. **Matching** lowercases and strips accents (Unicode NFD), without locale rules.

## Data (expand only; one-version rollback stays safe)

- `mappings.plan_ids_json` (text, nullable): Plans playlists' plan ids, in the order they were chosen.
  - `plan_id` stays filled with the first plan in date order, so the previous release still works on rollback. It
    would follow only that plan, which is acceptable; release notes say so.
  - The new code reads `plan_ids_json`, falling back to `[plan_id]`.
- `mappings.skip_words_json` (text, nullable): the playlist's skip words.
- New table `mapping_skip`:
  - columns: `mapping_id` (cascade delete), `plan_id`, `skipped_by`, `skipped_at`;
  - primary key: (`mapping_id`, `plan_id`).
- New setting `skipWords`: a string array, default `[]`.
- Migration `0003`, and `compat.json` updated by the project's existing rule. Never edit `0001` or `0002`.

## API

- `POST /api/mappings` for kind `plan`:
  - accepts `planIds: string[]` (1 to 20);
  - `planId` is still accepted, meaning `[planId]`;
  - each plan is checked in Planning Center (`unknown_plan`).
- `PATCH /api/mappings/:id`:
  - `planIds` (Plans playlists only, otherwise `plan_only_for_plan`);
  - `skipWords: string[]` (setlists and songbooks only, otherwise `skip_not_for_plans`).
- `POST /api/mappings/:id/skip {planId}` and `DELETE /api/mappings/:id/skip/:planId`. Both are for setlists and
  songbooks only, and both re-sync.
- Settings `PUT` accepts `skipWords`.
- The mapping view adds: `planIds`, the chosen plans' titles and dates, `skipWords`, `skippedPlanIds` and
  `missingPlanCount`.
- One shared function, in `src/shared/`, decides whether and why a plan is skipped. Both the sync and the card use it,
  so they can never disagree. Shape: `skipReason(plan, { skippedPlanIds, playlistWords, globalWords, pinnedPlanId })`,
  which returns null or `{ kind: 'plan' } | { kind: 'word', word, scope: 'playlist' | 'all' }`.

## Left to the builder

- Exact component structure, styling and copy beyond the text quoted above (the coming theme work will restyle it).
- How many upcoming plans the card lists, around 6.
- Whether ended rows in `mapping_skip` are pruned (keeping them is fine).
- Test layout. Expected coverage:
  - pure tests for `skipReason` and the multi-plan decision;
  - route tests for every new rule and refusal;
  - web tests for the checklist, skip and un-skip, and both help texts;
  - the e2e setup path still passing;
  - a test that a rolled-back schema-2 app still reads a schema-3 database (the migration compat check).
