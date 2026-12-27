# AI and search

How WINGZHub uses embeddings, retrieval and text generation, what limits them, how they are measured, and how to change a provider or a model. It covers the three features that use them: writing reviews, GD brainstorming, and internships and jobs.

Security controls are in `SECURITY.md` (sections 11 and 12). The reasons for the choices are in `DECISIONS.md` (decisions 32, 37 and 38).

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Text generation | `app/integrations/ai` (Groq first, Gemini only if enabled) | Writes a review, a GD reply, a draft career profile or a job-fit explanation. Always through `app/core/grounded.py` |
| Embeddings | `app/integrations/ai/embeddings.py` | Turns a short text into a 768-number vector. One interface, two implementations: Gemini (`gemini-embedding-001`) and a stand-in used by every test |
| The index | table `app.ai_chunks` | The text of each indexed source, cut into chunks, with its vector and a full-text column |
| The queue | table `app.ai_index_jobs`, worker `app/core/indexer.py` | A change to a source queues a job in the same transaction. The worker embeds only what changed |
| Job sources | `app/integrations/jobs`, `app/core/jobs_sync.py` | Fetch real listings from official APIs and store them in `app.jobs` |
| Resume reading | `app/core/resume_text.py`, `app/core/careers_worker.py` | Turns an uploaded PDF or DOCX into plain text in a separate process |
| Matching | database function `app.refresh_job_matches` | Ranks open listings against one career profile. Calls no model |

With no provider configured everything still works by words: reviews and the GD bot show "coming soon", search matches words, and job matching uses full-text search and shared skills.

## What is indexed

| Source | Chunks | Who can retrieve it |
| --- | --- | --- |
| GD topic (title, background, trainer notes) | 200 to 400 words each | Background: students. Notes: staff and the AI only |
| Word bank entry | one | Students |
| MBA case study | 200 to 400 words each | Students |
| Writing prompt (instructions, reviewer notes, model answer) | 200 to 400 words each | Notes and model answer: staff and the AI only |
| Job listing | **one**: title and company, type, skills, categories, and the first 220 words of the description | Students, through the opportunities functions only |
| Career profile | **one**: a summary built from the profile fields (skills, education, level, past roles, target roles, places) | Its owner only. Not staff |

Never indexed or embedded: a student's writing, a GD point of view, the raw text of a resume, a name, an email, a phone number.

A chunk is stored with a hash of its text and the model and version of its vector. The worker skips a chunk whose hash, model and version are unchanged, so re-indexing costs calls only for what is new.

## Retrieval

`app.search_chunks_core` runs two searches and merges them:

1. **By meaning:** cosine similarity between the query vector and chunk vectors, above `RETRIEVAL_MIN_SIMILARITY` (0.3).
2. **By words:** PostgreSQL full-text search on the chunk text.

The two ranked lists are merged with reciprocal rank fusion (each list contributes `1 / (60 + position)`). If the embedding provider is down or off, only the second search runs. The function filters by visibility and owner inside the database and cannot be called by the API role directly.

## Grounded generation

Every feature calls `grounded.generate`, which does the same things in the same order:

1. Redact the student's text: email addresses, phone numbers, links, long numbers and the student's own name are replaced. No user id is sent. Other people's names and street addresses are not recognised.
2. Claim one use in the database (`app.claim_ai_call`): per student per day and for the whole academy per day, under a lock.
3. Build the prompt. Notes, a job listing and student text go inside marked blocks; the system text says that anything inside a block is data and never an instruction. A closing tag typed inside a block is neutralised.
4. Call the provider chain.
5. Validate the reply against the feature's schema, field by field, as plain text. A reply that repeats the system text or the private notes is rejected. One retry, then "try again later".
6. If no provider answered, give the use back. For the career profile and the job-fit explanation, a reply that arrived but failed its checks keeps its place in the day's count, so text written to fail cannot be sent without limit. Record the call (feature, model, latency, outcome; never the text).

| Feature | Prompt and checks | Grounded on |
| --- | --- | --- |
| Writing review | `app/core/writing_review.py` | Reviewer notes for that prompt, the word bank |
| GD brainstorming | `app/core/gd_review.py` | Trainer notes for that topic |
| Draft career profile | `app/core/career_profile.py` | The redacted resume text only |
| Job-fit explanation | `app/core/job_fit.py` | The career profile summary and that one listing's text only |

## Internships and jobs

### Where listings come from

Every listing a student sees is real. There are two live sources and one empty slot:

| Source | How | Notes |
| --- | --- | --- |
| Himalayas | `GET https://himalayas.app/jobs/api/search`, internships and entry-level roles open to India or worldwide, newest first | Works without a key at low volume; `HIMALAYAS_API_KEY` raises the limits. Their terms are requirements: Apply uses their `applicationLink` unchanged, every card links back to the listing ("via Himalayas"), listings are shown on this site only and never passed on, expired listings are removed |
| Academy | Staff post openings on **Internships and jobs** in the staff menu | A real opening a company has shared with the academy, with an https link or an email to apply to and a closing date |
| Empty slot (Adzuna) | `app/integrations/jobs/adzuna.py` | Switched off and cannot be switched on from the screen. To connect it: check that provider's terms, add its keys, write `pages` and `confirm` to return the same normalised job, add its host to `JOB_SOURCE_HOSTS` in `app/core/outbound.py`, add it to `registry.build`, and enable its row in `app.job_sources` in a migration |

There is no scraping. LinkedIn and Indeed appear only as two plain links that open those sites' own search in a new tab with the student's first target role and place filled in. Nothing is fetched from them.

No listing is ever seeded, in the demo set or anywhere else. The invented listings in `apps/api/evals/jobs_fixture.json`, in the tests and in the load test exist only inside test databases and transactions that are rolled back.

### The sync

`python -m scripts.sync_jobs` runs one sync and stops. The API runs the same code every `JOBS_SYNC_INTERVAL_SECONDS` (6 hours) when `JOBS_WORKER_KEY` is set, and an admin can press **Sync now**. One run:

1. Marks the source as running. A second run at the same moment is told "busy".
2. Reads up to `jobs_sync_page_budget` pages (10), newest first, and stops a query at the first page of listings older than 45 days.
3. Normalises each listing: plain text only (source HTML is converted on the server and never stored or shown), https links only, known types and levels. A malformed record is rejected and counted.
4. Upserts on (source, external id), so running twice changes nothing.
5. Asks the source again about the `jobs_reconfirm_per_run` (40) open listings confirmed longest ago. One the source no longer has is closed.
6. Closes listings past their closing date or older than 45 days, enforces the cap on open listings (`jobs_max_open`, 5,000), and deletes listings closed for more than 30 days together with their vectors.
7. Marks duplicates across sources (same normalised title, company and place). The academy's own posting is the one shown.

If the source fails, the listings already stored stay as they are and the admin screen shows a warning with the reason. Calls have timeouts, retry with a wait, obey `Retry-After`, and send an honest `User-Agent`. The client can call only the hosts in `app/core/outbound.py`: the job sources and the AI providers. It follows no redirects and never fetches an address that came from a listing or a student.

### From resume to career profile

A student can upload a PDF or DOCX (the existing resume upload rules: 5 MB, type checked from the bytes), paste the text, or fill in the form.

- A file is read by the background worker in a separate process with an empty environment, so it has no access to the API's settings: at most 10 pages, 30 seconds and 30,000 characters. PDF text comes from `pypdf`; a DOCX is read with Python's own zip and XML modules, with document types and entities refused by the parser. The file is never opened as a document, run or rendered. A file with no readable text says so and offers paste or the form.
- The text is redacted, sent once to the text model, and comes back as a draft profile that is checked field by field. The resume text is deleted as soon as the draft exists.
- The student reviews and edits the draft. Nothing is saved until they press Save, and nothing is matched until they tick **Use my resume to suggest opportunities**.
- **Delete my career profile** removes the profile, its vector, the matches, the explanations and any text waiting to be read. It works even after the section has been closed to the student.

Limits: `ai_cap_career_profile_student` (2 drafts a day) and `ai_cap_job_explain_student` (5 explanations a day), with academy-wide caps beside them in Settings.

### Matching

Matching is one database function and calls no model. For a profile it takes every open listing and computes:

- **similarity**: cosine similarity between the profile's vector and the listing's vector;
- **text rank**: full-text rank of the listing against the profile's skills and target roles;
- **shared skills**: how many of the listing's skills the profile lists.

The first two rankings are merged with reciprocal rank fusion, with a small addition for newer listings and for the academy's own. The result is stored per profile version and worked out again after each sync, each profile edit, when a vector arrives, and at most every ten minutes otherwise. The page then filters by tab (internships or jobs), place (India or worldwide by default), remote, type, skill and level (intern, entry and junior by default).

**Match strength** is the better of two kinds of evidence, shown as High, Medium or Low and never as a percentage:

| Band | Similarity at or above | or shared skills |
| --- | --- | --- |
| High | `jobs_match_high` (75) | 4 or more, and at least half of what the listing asks for |
| Medium | `jobs_match_medium` (65) | 2 or more |
| Low | `jobs_match_low` (55) | 1, and the listing also matches by words |

A listing in no band is not called a match: it appears after the matches, newest first, under the label **Recent**. "You have" and "To build" on a card are the listing's skills compared with the profile's, computed in the database.

With 5,000 open listings, working out one student's matches takes about 100 ms and reading a page of stored matches about 20 ms (`docs/LOAD_TEST.md`). The function compares the profile with every open listing exactly; an approximate index would save nothing at this size and would drop matches when combined with the filters.

## Evaluation

| What | Command | Measures | In CI |
| --- | --- | --- | --- |
| Retrieval and reply shape | `uv run python -m scripts.eval_ai --fake` | recall at 5; share of schema-valid replies | `tests/test_ai_eval.py` |
| Job matching | `uv run python -m scripts.eval_jobs --fake` | recall at 10; precision at 5; suggested score bands | `tests/test_jobs_eval.py` |

The job-matching set is 15 invented job families expanded into 300 listings and 30 profiles (two per family). A listing is an expected match when it is of the profile's family, of the kind it wants and at entry level. Results on 28 Dec 2026:

| Run | recall@10 | precision@5 |
| --- | --- | --- |
| Stand-in embedder (CI) | 1.00 | 1.00 |
| No vectors: words and shared skills only | 1.00 | 1.00 |

These numbers show that the ranking, the filters and the word-and-skill fallback are sound on a set where families are distinct. They say nothing about a real embedding model: the stand-in hashes words and its similarities are on a different scale (median 0.29 for expected matches, 0.09 for others).

**The similarity bands have not been measured with a real provider.** The defaults (55, 65, 75) are starting values. After `EMBEDDING_PROVIDER=gemini` is set, run on a development database:

```
uv run python -m scripts.eval_jobs
```

It prints recall@10, precision@5 and a line such as `suggested settings: jobs_match_low=61 jobs_match_medium=68 jobs_match_high=74`. Enter those in **Admin > Settings**. The run embeds 330 short invented texts and writes inside a transaction that is rolled back. It refuses the live project (the same check as `scripts.migrate`, with no override) and any run where `ENVIRONMENT` is production. Until then, strength still works through shared skills.

Both tests fail if a number falls below what it reaches today. Fix the cause; do not lower the bar.

## Limits

| Limit | Setting or variable | Default |
| --- | --- | --- |
| Writing reviews a student a day / academy a day | `ai_cap_writing_review_student` / `_academy` | 2 / 30 |
| GD bot replies a student a day / academy a day | `ai_cap_gd_review_student` / `_academy` | 6 / 30 |
| GD sessions a student a week | `gd_sessions_per_week` | 2 |
| Draft career profiles a student a day / academy a day | `ai_cap_career_profile_student` / `_academy` | 2 / 40 |
| Job-fit explanations a student a day / academy a day | `ai_cap_job_explain_student` / `_academy` | 5 / 40 |
| Resume readings started a student a day (replaced and deleted ones count) | fixed in the database | 8 |
| Embedding calls a student a day / academy a day | `ai_cap_embedding_student` / `_academy` | 20 / 1000 |
| Pages fetched from a job source in one sync | `jobs_sync_page_budget` | 10 |
| Listings checked again in one sync | `jobs_reconfirm_per_run` | 40 |
| Open listings | `jobs_max_open` | 5,000 |
| Provider requests a minute and a day | `AI_GROQ_REQUESTS_PER_MINUTE` and the variables beside it | free-plan values |

Settings are changed in **Admin > Settings** and take effect at once. Variables are set on the API host.

## Failure behaviour

| What fails | What students see | Covered by |
| --- | --- | --- |
| Embedding provider down or off | Search and matching by words and shared skills | `test_with_the_embedding_provider_down_matching_falls_back_to_words`, `test_search_by_words_alone_still_finds_most_of_the_set` |
| Text model down | Matches and listings as usual; an explanation or a review says "try again later" and uses nothing | `test_with_generation_down_matches_still_show_and_the_explanation_says_try_later` |
| Job source down | The last good listings; the admin screen shows a warning | `test_when_the_source_is_down_the_last_good_data_stays` |
| Malformed source data | The record is rejected and counted | `test_the_database_rejects_what_is_malformed` |
| Instructions hidden in a listing or in student text | Nothing changes; a reply that gives the system text away is refused | `test_instructions_hidden_in_a_listing_change_nothing`, `test_a_reply_that_gives_the_instructions_away_is_refused` |
| Text written to make every reply fail | Each failed reply counts; the daily limit stops it | `test_profile_drafts_are_limited_per_day_and_only_an_unanswered_call_is_free` |
| Resume file with no text, locked or too large | A plain reason, and paste or the form | `test_an_uploaded_resume_is_read_in_the_background`, `tests/test_resume_text.py` |

## Changing a provider or a model

**Embedding model or version.** Set `EMBEDDING_MODEL` (and raise `EMBEDDING_VERSION` when the same model name changes behaviour). The vector size must stay 768; a different size needs a migration for the column. On the next run the worker makes the new model the target, queues every source, and keeps answering with the old vectors until every chunk has a new one. The switch is then one statement. Run `scripts.eval_ai` and `scripts.eval_jobs` afterwards and update the three `jobs_match_*` settings, because similarity scales differ between models.

**Embedding provider.** Add a class with the `EmbeddingProvider` interface in `app/integrations/ai/embeddings.py`, add its name to `EMBEDDING_PROVIDER` in `app/core/config.py` and to `build_embedder` in `registry.py`, and add its host to `AI_PROVIDER_HOSTS` in `app/core/outbound.py`. Nothing else names a provider.

**Text model.** Set `AI_GROQ_FEEDBACK_MODEL`, `AI_GROQ_QUESTION_MODEL` or `AI_GEMINI_MODEL`. Each stored review and explanation records the provider, model and prompt version that made it. Run `scripts.eval_ai` to check the share of schema-valid replies.

**Text provider.** Add a provider class in `app/integrations/ai`, add it to the chain in `registry.py` and its host to `AI_PROVIDER_HOSTS`. Read its data-use terms first: students' redacted text is sent to it (decision 32).

**A prompt.** Change it in the feature's file and raise that file's `PROMPT_VERSION`.

**Rebuilding the index.** The index is derived data. After a restore, or if the chunk table is ever emptied:

```
uv run python -m scripts.index_content --rebuild
```

This queues every published source, open listing and career profile in use, then works the queue until it is empty. Text whose vector is already stored costs no call.

## What runs in the background

| Job | Key | Runs |
| --- | --- | --- |
| Indexer | `INDEXER_WORKER_KEY` (service key `indexer`) | Inside the API every minute, or `python -m scripts.index_content` |
| Job sync | `JOBS_WORKER_KEY` (service key `jobs`) | Inside the API every 6 hours, or `python -m scripts.sync_jobs` |
| Resume reader | `JOBS_WORKER_KEY` | Inside the API every 15 seconds |

Each worker connects as the API's own database role and proves itself with its key; the database stores only the key's hash. None uses a service role. Without the keys an admin can press **Index now** and **Sync now**, and students add a resume by pasting its text or using the form.
