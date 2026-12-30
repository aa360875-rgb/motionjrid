# Personal Content OS: architecture

One local app takes a topic from first signal to published post, then learns from the result. AI drafts, you approve, code enforces the rules.

**Status:** phase 1 (the MVP) is built and runs locally, see the [README](../README.md). It publishes by hand. From phase 2 it already has the RSS reader and Rewrite in My Style, without scoring or story grouping. n8n, Sheets, Postiz and post analytics are not built.
**Different from the design for now:** duplicate checks compare words, not meaning, so a reworded topic can slip through. Local embeddings replace this once a model is chosen. The word-overlap check against a source is not built either.
**Placeholders:** anything written `<LIKE_THIS>` is a value nobody has measured or decided yet.

## 1. System

```
                        YOU (browser: PC, or phone through Tailscale)
                                          │
┌─────────────────────────────────────────▼──────────────────────────────────────────┐
│ UI: COMMAND CENTER      React + Vite, RTL                                          │
│ Radar │ Topic Bank │ Studio (cards) │ Queue │ Analytics │ Questions │ Settings     │
└─────────────────────────────────────────┬──────────────────────────────────────────┘
                                          │ REST /api/v1
┌─────────────────────────────────────────▼──────────────────────────────────────────┐
│ CORE API                Fastify + TypeScript. The only code that writes to the DB  │
│ topics · dedup · studio · LEXICON · approval · scheduler · analytics · versions    │
└────┬──────────────────────┬──────────────────────────┬──────────────────────┬──────┘
     │                      │                          │                      ▲
┌────▼───────────┐ ┌────────▼───────────────┐ ┌────────▼──────────┐ ┌─────────┴──────┐
│ DATABASE       │ │ MODEL LAYER            │ │ PUBLISHER         │ │ AUTOMATION     │
│ SQLite (WAL)   │ │ Claude API: writing,   │ │ manual │ postiz   │ │ n8n: timers,   │
│ + FTS5         │ │ scoring (JSON schemas) │ │ direct │ dry_run  │ │ feeds, metrics,│
│ + sqlite-vec   │ │ Local: embeddings      │ │                   │ │ Sheets, alerts │
└────┬───────────┘ └────────────────────────┘ └────────┬──────────┘ └────────▲───────┘
     │ nightly encrypted backup                        │                     │
     ▼                                                 ▼                     │
  off-site copy         Instagram · Threads · TikTok · X · Pinterest · YouTube Shorts
                                                       metrics, comments ────┘

PRODUCTION (files on disk):  Studio ──brief.json, shot list──► film ──► ali-reel / DaVinci
                             Queue  ◄──final.mp4, final.srt──────────────────┘
```

Four rules keep the layers separate:

1. **n8n never touches the database.** It calls `/api/v1` with a limited token. Every workflow can be deleted and rebuilt without losing data or rules.
2. **The model never triggers an action.** It returns JSON that is validated against a schema and saved as a draft.
3. **Publishing safety lives in the database.** Triggers reject an unapproved or unchecked post whoever writes the row, including a buggy workflow.
4. **Providers sit behind one interface**: `validate`, `submit`, `cancel`, `status`. Replacing Postiz changes one file.

## 2. Data flow

```
RSS / API / link / your idea
   │  fetch → clean URL → drop repeats → group items about one story → score
   ▼
RADAR ──promote──► TOPIC: future_idea ──similarity check──► clear ───────────┐
                          ▲                    └► overlap: 3 new angles, or  │
                          │                       you override with a reason │
                          │                                                  ▼
                          │                                            in_production
                          │        3-5 hooks → pick one → cards (spoken + visuals)
                          │                                                  │ film, edit
                          │                                                  ▼
                          │                                               filmed
                          │            one version per platform → LEXICON → in_review
                          │                                                  │ approve
                          │                                                  ▼
                          │                         scheduled → publishing → published
                          │                                                  │
                          └── similar winners, audience questions ◄── metrics snapshots
```

## 3. Data model

Full definition: [`db/schema.sql`](../db/schema.sql).

| Area | Tables | Purpose |
|---|---|---|
| Radar | `sources`, `source_items`, `trend_clusters` | Feeds, the items found, and stories with their scores |
| Topics | `topics`, `topic_embeddings`, `similarity_checks` | The bank, its vectors, and every duplicate decision |
| Studio | `scripts`, `cards`, `card_revisions`, `card_dependencies`, `assets` | Card-level editing with history |
| Lexicon | `lexicon_rules`, `lexicon_state`, `lexicon_checks` | Rules, a rules version, and results per post revision |
| Publishing | `channels`, `posting_slots`, `posts`, `post_revisions`, `approvals`, `publish_attempts` | Queue, schedule and delivery record |
| Analytics | `channel_metrics`, `post_metrics`, `post_features`, `alerts`, `audience_questions` | Snapshots, growth, attribution, ideas |
| Engineering | `prompts`, `prompt_versions`, `workflow_versions`, `runs`, `audit_log` | Versions, rollback, dry runs, cost |

**Rules enforced by the database, each with a test** (`npm install && npm test`):

- A topic can't enter production until a similarity check on its *current* title and angle is clear or overridden with a reason.
- Approval belongs to one exact revision. Editing a scheduled post sends it back to review.
- Changing any lexicon rule invalidates earlier checks. A post can't move to publishing until it passes the new rules (section 4.4 covers posts Postiz already holds).
- A publish request that got no answer blocks a second one, so a timeout can't cause a double post.
- AI can't overwrite a locked card.
- Prompt versions can't be edited. Rollback just points to an older version.

## 4. How each module works

### 4.1 Ingestion and trend radar

- **Order of preference:** RSS, then official APIs, then scraping. Scraping is limited to listed domains, respects robots.txt, and is throttled per domain.
- **Score:** `velocity + sources covering it + freshness + fit with your pillars − already covered`. Each part is saved, so the UI shows *why* a topic ranks. Weights start equal at `<TUNE_AFTER_30_DECISIONS>`, using what you promote and dismiss.
- **Exclusion list:** tired formats such as "X vs Y" comparisons are pushed down before you see them.
- **Rewrite in My Style:** extracts the facts with their links, then writes from the facts and not from the source text. A check flags any run of `<8>` or more words shared with the source. Every factual claim keeps its link. One without a source is marked "verify".

### 4.2 Topic bank and deduplication

1. Embed `title + angle` locally, and find the nearest topics by cosine distance plus shared keywords. Keywords catch product names that embeddings blur.
2. The model compares only the top 5 and answers: same topic, same topic with a new angle, or different.
3. Overlap returns the earlier post and three fresh angles.

Thresholds are `<CALIBRATE>`: label about 50 pairs of your own topics before trusting a number. Iraqi dialect mixed with English terms is exactly where a published benchmark won't transfer.

**Google Sheets:** the app writes the bank to a read-only tab. An `Inbox` tab is read for new ideas. Full two-way sync is left out on purpose, because two editable copies cause silent overwrites.

### 4.3 Hook, script and visual studio

Each card holds the spoken line, on-screen text and visual cues (`broll`, `screen`, `motion`, `talking_head`).

- The model writes 3-5 hooks that must differ in type: question, bold claim, pain point, result first, mistake.
- Editing one card saves a new revision of that card only. Cards written from it, such as the hook or CTA, become **stale**.
- Stale unlocked cards get a suggested update shown as a diff. Locked cards only show a warning. Nothing else moves.
- Platform captions record which card revisions they came from, so they become stale the same way.

**Hand-off to production:** export `brief.json`, a script and a shot list into the video folder. `ali-reel` uses only words you actually said, so the script guides filming and never overrides the recording. It returns `final.mp4` and `final.srt`, which attach to the topic. On-screen text keeps your existing style guide (Thmanyah, RTL, clear of the caption band).

### 4.4 Lexicon guardrail

This is plain code, not a prompt. The model is told the rules too, but only the code decides.

- **Arabic-aware matching:** ignores tashkeel and tatweel, treats أ/إ/آ/ا as one letter, and optionally matches attached prefixes (و ف ب ل ك ال). Replacement keeps the prefix.
- **Actions:** `replace`, `block`, `warn`, optionally for one platform.
- **Runs three times:** after generation, on entering review, and just before the post is handed to the publisher.
- **When a rule changes:** every scheduled post is re-checked at once. One that now fails is cancelled at Postiz and returned to review. This has to happen at that moment, because Postiz publishes without asking the app again.
- **Replacements are shown as a diff.** Swapping a word can break gender agreement in the sentence, so a person must see it.
- **Rule editor:** has a test box, and previews which existing drafts a new rule would change.

### 4.5 Queue, scheduling and publishing

| UI tab | Post states |
|---|---|
| All | everything |
| In Review | `in_review`, `approved`, `failed`, `needs_check` |
| Scheduled | `scheduled`, `publishing` |
| Published | `published` |

- **Publish now** still passes every gate.
- **Next open slot** takes the first free slot for that channel.
- **Best window** ranks weekday and time blocks by median reach at the same post age, pulled toward your overall average when a block has few posts. Below `<MIN_POSTS_PER_CHANNEL>` posts it falls back to your slots and says so.

The post is handed to Postiz **when you schedule it**, not at posting time. A power or internet cut at home then doesn't stop it. Editing it cancels the remote job first. If the cancel fails, the edit is refused.

What each platform allows (searched 2026-12-30, vendor pages could not be opened directly, so re-check before integration):

| Platform | Derived format | Constraint that matters |
|---|---|---|
| Instagram | Reel or carousel, caption | Professional account. The daily API cap (Meta's pages disagree: 50 or 100) is far above your volume |
| Threads | Short text opinion or question | 250 API posts per 24 hours |
| TikTok | Vertical video, short caption | An unaudited app can only post **privately**. Creator must preview and consent |
| X | One-line take or thread | Paid per use: $0.015 a post, **$0.20 with a link**. Leave links out |
| Pinterest | Vertical cover or infographic, search title | Trial access makes Pins only you can see. Public Pins need Standard access |
| YouTube Shorts | Same video, search-led title | The private lock on unverified projects was reportedly lifted in Nov 2026. Test one upload |

### 4.6 Analytics

- **Net growth** is today's followers minus the previous snapshot. A missing day shows as a gap, never as zero.
- **Post snapshots** are taken at 1, 24 and 72 hours, 7 and 28 days, so posts are compared at the same age.

**Attribution matrix.** Rows are pillar, hook type, format and length. Columns are follows, saves and shares per 1,000 reached. Every cell shows the number of posts behind it and one of these labels:

| Label | Meaning |
|---|---|
| Measured | The platform reports it for that post |
| Estimated | Follower growth above that channel's normal day, split across recent posts by reach |
| Not available | The platform does not report it. Shown blank, not as zero |

> **"What drove followers" can't be fully measured.** Meta's reference lists per-post `follows` for feed posts and stories, not Reels. No official TikTok field for followers gained per video turned up either. For your main format this column will be an estimate, and the dashboard must say so. Saves and shares are the stronger signal.

- **Slowdown alert:** 7-day net growth falls below `<X>%` of the previous 28-day median, on two checks in a row. It needs 35 days of history and lists what changed: posting frequency, reach per post, or format mix.
- **Similar winners:** takes the top posts by saves and shares per reach *within one channel*, names the shared pattern, and proposes topics. Those go through the normal similarity check.
- **Question log:** comments and DMs are grouped by meaning. Three people asking the same thing outranks one loud comment. One click makes a topic. Start with pasted text. DMs come last because they need the heaviest permissions.

### 4.7 Versioning, dry runs and rollback

- **Prompts:** each version is fixed, with its model and settings. To promote one, run it on `<10-20>` saved topics and compare side by side.
- **Workflows:** n8n JSON is exported to git. The database records which commit is live. Rollback re-imports the earlier file.
- **Dry run is the default.** Without `LIVE_PUBLISH=true`, the publisher factory returns only the dry-run adapter, which records the exact request and sends nothing.

## 5. Stack

| Layer | Choice | Monthly cost | Upkeep | Build speed | Why not the alternative |
|---|---|---|---|---|---|
| UI | **React + Vite** | $0 | Low | Fast | Next.js adds server features a one-person app won't use. Retool or Appsmith are weak at RTL and card editing |
| API | **Fastify + TypeScript** | $0 | Low | Fast | Matches your Node skills. Python would add a second language |
| Database | **SQLite (built into Node)** | $0 | Very low | Fast | Postgres or Supabase pays off with several users. This is one file to back up |
| Automation | **n8n, self-hosted** | $0 | Medium | Fast | Good for connectors, poor for business rules. Make and Zapier charge by usage |
| Writing model | **Claude Opus 5.6** | about $12 * | None | Fast | Dialect and hooks are where quality shows. Sonnet 5.6 costs half: switch if a blind test on your topics shows no difference |
| Bulk scoring | **Claude Haiku 5.5** | about $1 * | None | Fast | High volume, simple decisions |
| Embeddings | **Local multilingual model** | $0 | Low | Medium | `multilingual-e5-small` or `bge-m3`. Pick with the calibration pairs |
| Publishing | **Postiz Cloud** | $29 or $39 ** | Low | Fast | See below |
| Metrics | **Postiz analytics first** | included | Low | Fast | Windsor's free tier is one source, one account, no scheduled sync. Basic is $19-23. Add it only for a field you're missing |

\* Estimate, not a quote. Opus: 30 topics, each with 3 calls of 8k tokens in and 5k out, at $4/$20 per million. Haiku: 100 items a day at 1.5k in and 0.3k out, at $0.10/$0.50.
\** Third-party listings: $29 for 5 channels, $39 for 10. Confirm on postiz.com.

**The publishing choice:**

| | Postiz Cloud | Postiz self-hosted | Direct APIs |
|---|---|---|---|
| Cost | $29-39 | $0 plus a server (2 GB RAM minimum, 4 GB safer) | Near $0, X per post |
| App reviews | Uses Postiz's approved apps | **Yours to pass**, including TikTok's audit | **Yours to pass** |
| Works while your PC is off | Yes | Only on a server | Only on a server |
| Upkeep | None | Postgres, Redis, Temporal | Six APIs |

Self-hosting looks free, but the real cost is passing the TikTok and Pinterest reviews yourself. Use Cloud once you publish enough to justify it. Before that, use `manual` mode: the app prepares caption and file, you post, then paste the link.

**Expected monthly total:** about $13 for phases 1-2, and about $42-52 from phase 3.

## 6. Implementation plan

| Phase | Build | Done when |
|---|---|---|
| **0. Foundation** | Schema and tests (**done**), API, backup script (**done**). The dry-run publisher comes with the Postiz adapter in phase 3 | A backup restores into a working app |
| **1. MVP** (**built**) | Manual ideas and RSS, topic bank, similarity check, hook and card studio, lexicon with editor, review queue, `manual` publishing, prompt versions | 10 real videos went from idea to published through the app, with no banned word getting past |
| **2. Radar and automation** | n8n, story grouping and scoring, Rewrite in My Style, Sheets, `ali-reel` hand-off, platform versions | A week of radar gives you at least `<N>` topics you'd actually film |
| **3. Publishing** | Postiz adapter, slots, cancel and reconcile. Order: Instagram and YouTube, Threads, TikTok, Pinterest, X | 20 scheduled posts, no doubles, none lost, including one with the PC switched off |
| **4. Decisions** | Metrics snapshots, growth, matrix, alerts, similar winners, question log, best window | 35 days of clean data, and one decision changed because of it |
| **5. Scale, if needed** | Move to a VPS, Postgres, Windsor, DMs | Only when a specific limit hurts |

**Start in phase 1, not 4:** record follower counts daily by hand. Growth history can't be rebuilt later.

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| API key leak | Someone spends your credit or posts as you | Keys in `.env` outside git, or n8n's credential store. The database holds only references. Spending limit on the Claude account. Secret scan before commit |
| App exposed online | Full control of your accounts | Listen on `127.0.0.1`. Phone access through Tailscale only. Never forward a port |
| Hostile text in a scraped page | The model is told to do something else | Fetched text is passed as data, that call has no tools, output must fit a schema, a person approves |
| Malicious link in a source | The fetcher reaches your home network | Block private addresses, re-check after redirects, cap size and time |
| Double or missing post | Damages trust | One live attempt per post. No answer becomes `needs_check`, never an automatic retry |
| Rate limits | Failed jobs | Queue per provider, honour `Retry-After`, back off with jitter, stop after repeated failures |
| Platform rule change | One channel stops | Adapters are isolated. Any channel can drop to `manual` |
| Copyright | Strikes, removal | Store link and short excerpt only, overlap check, `license` on every asset. `unknown` can't be scheduled. Press images and game footage need a source |
| Wrong facts from AI | Damages credibility | Claims carry links. Prices, dates and specs always need your check |
| Unofficial scrapers | Account ban | Never scrape a platform you publish to with your own account |
| Disk failure | Everything lost | Nightly encrypted off-site backup with a monthly restore test |
| Audience privacy | Exposes private messages | Usernames hashed, DM text deleted after `<90>` days, DMs excluded from model calls by default |
| Over-building | A system and no videos | Each phase must be used for real before the next starts |

## 8. Decisions needed

1. **Publishing budget.** Is $29-39 a month acceptable from phase 3? *Default: `manual` until then, then Postiz Cloud. The 5-channel plan covers everything except X.*
2. **Lexicon rules.** The list of banned words and replacements has to come from you. *Default: starts empty.*
3. **Style samples.** 5-10 of your best scripts or transcripts, for "My Style". *Default: neutral Iraqi, which will sound generic.*

## Sources

- TikTok: [Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post), [sharing guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines), [Display API](https://developers.tiktok.com/docs/en/display-api-overview)
- Meta: [Instagram publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [media insights](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights/), [Threads posts](https://developers.facebook.com/docs/threads/posts/)
- [X pricing](https://docs.x.com/x-api/getting-started/pricing), [Pinterest access tiers](https://developers.pinterest.com/docs/key-concepts/access-tiers/), [YouTube revision history](https://developers.google.com/youtube/data/revision_history)
- Postiz: [plans](https://docs.postiz.com/cloud/plans), [system requirements](https://docs.postiz.com/installation/system-requirements), [third-party price check](https://www.blotato.com/blog/postiz-pricing)
- [Windsor pricing](https://windsor.ai/documentation/reference/pricing/)
