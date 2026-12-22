# Company preparation and question bank - research data

Date checked: **2026-12-23**

One JSON file per company: `tcs.json`, `infosys.json`, `wipro.json`, `accenture.json`,
`cognizant.json`, `capgemini.json`. Each file holds a `company` object (overview, hiring
process, tips, rounds) and a `questions` array.

**Every question in these files is "reported by candidates / preparation sites". None of
them is official, and none was published by the company. Everything here is a draft and
must be reviewed and approved by a trainer before students see it.**

## Method

1. Company process, rounds and tips were taken from the company's own careers pages where
   the page could be opened. Where the official site does not state a detail (most
   companies do not publish section counts or timings), a secondary source was used; the
   `source_url` then points to that page, `source_is_official` is `false`, and the text says
   "as reported by candidates / preparation sites".
2. Questions were collected only from pages that were actually opened on the date checked.
   Each question stores the exact page in `source_url`. Nothing was written from memory
   and no question was invented. Pages that could not be opened are not cited.
3. Question statements are re-worded; numbers, options and logic are unchanged so that it
   is the same reported question. Site solutions were not copied. Reading-comprehension
   passages and questions that depend on images were skipped. Coding problems are
   summarised.
4. Answers and working are our own. Every aptitude, reasoning, pseudocode and coding
   answer marked `"verified": true` was recomputed by a script
   (`common.py` plus one generator per company, which refuse to write a file if any check
   fails, and `validate.py` for structure). The scripts were kept in the session scratch
   folder, not in the repository. `"verified": false` means the answer is a language,
   concept or HR answer (or a logic answer worked by hand) that cannot be checked by
   calculation.
5. `year_reported` is the year given by the source for the drive or interview. It is `null`
   when the source gives no exam year; the article date is then noted in `source_name`.

## Two kinds of question source - please read

| Kind | Sites | What it really is |
|---|---|---|
| Candidate accounts | GeeksforGeeks interview experiences, IndiaBIX placement papers | First-person posts by candidates. These are the best evidence that a question was asked. Mostly interview, coding and HR questions, usually with a year. |
| Preparation-site collections | Talent Battle "previous year questions" pages, two items from PrepInsta | Pages that a coaching site publishes under the company's name. Only the Talent Battle TCS numerical and reasoning pages state that the questions are from the actual test. The other pages give no exam year and do not say how the questions were collected. |

Most aptitude, reasoning, verbal and pseudocode questions come from the second kind,
because candidate posts rarely remember exact numbers. The trainer should treat those as
"typical questions for this company according to a preparation site", not as proof that
the exact question appeared. `source_name` on each question states which kind it is.

## Sources per company

| Company | Official pages opened | Official pages that could not be read | Secondary sources for rounds |
|---|---|---|---|
| TCS | tcsion.com NQT page (general NQT facts: centre-only, no negative marking, score valid 2 years) | tcs.com careers pages (`/careers/india/tcs-all-india-nqt-hiring` and others) returned HTTP 403 to automated access | PrepInsta syllabus page (section counts and minutes); GeeksforGeeks candidate posts (interviews) |
| Infosys | Infosys Certification (InfyTQ) examination guidelines PDF, dated 2022 - used only as background | infosys.com careers pages returned HTTP 403 | Unstop recruitment-process article (test sections); GeeksforGeeks candidate posts |
| Wipro | Wipro's Elite NTH page hosted on the Superset platform (written by Wipro, for the 2023 batch; treated as not official because it is on a third-party site) | careers.wipro.com/elite returned no readable content | Hitbullseye pattern page (128-minute pattern); GeeksforGeeks candidate posts |
| Accenture | accenture.com India "journey to Accenture" page and "pro tips" page | The India entry-level campus page returned 404 | Unstop recruitment-process article (section counts); GeeksforGeeks candidate posts |
| Cognizant | careers.cognizant.com India GenC programme page and "How we hire" page | - | Cognizant campus-hiring 2025 brochure as circulated by a university placement office (ptu.ac.in); GeeksforGeeks candidate posts |
| Capgemini | capgemini.com India recruitment-process page and interview-tips page | - | GeeksforGeeks candidate posts (question counts and timings) |

## Counts

| Company | Rounds | Questions | Aptitude | Reasoning | Verbal | Technical | Coding | HR | Verified by script |
|---|---|---|---|---|---|---|---|---|---|
| TCS | 3 | 39 | 12 | 5 | 4 | 7 | 5 | 6 | 20 |
| Infosys | 3 | 35 | 9 | 7 | 4 | 9 | 0 | 6 | 16 |
| Wipro | 3 | 36 | 11 | 7 | 5 | 5 | 2 | 6 | 20 |
| Accenture | 4 | 34 | 10 | 1 | 5 | 8 | 4 | 6 | 21 |
| Cognizant | 3 | 31 | 14 | 0 | 0 | 9 | 3 | 5 | 17 |
| Capgemini | 4 | 24 | 0 | 0 | 2 | 19 | 1 | 2 | 13 |
| Total | 20 | 199 | 56 | 20 | 20 | 57 | 15 | 31 | 107 |

Pseudocode and data-structure MCQs are stored with kind `technical`. Essay and
spoken-English tasks are stored with kind `verbal`.

## What could not be confirmed from official pages

- **Section counts, question counts and timings for every company.** None of the six
  official sites publishes them in a page we could read. All numbers in `sections` come
  from preparation sites or candidate posts and differ between drives and years.
- **TCS**: the Foundation / Advanced split and the Ninja / Digital / Prime interview
  categories. A search-engine summary of the official tcs.com NQT page shows the same
  split (Foundation 75 minutes, Advanced 115 minutes), but the page itself refused
  automated access, so it is not cited.
- **Infosys**: the current online test pattern and the three roles. The only official
  document read is from 2022.
- **Wipro**: the current-year pattern. Wipro's 2023-batch page describes an 80-minute test
  plus coding; preparation sites and candidates describe 128 minutes. The voice assessment
  is from a single 2025 candidate post.
- **Accenture**: the four campus stages, 90 questions in 90 minutes and the 45-minute coding
  round are not on the official site.
- **Cognizant**: the official site confirms the kinds of assessment but not their length.
  The 58-minute communication test comes from a Cognizant brochure hosted on a university
  site; the 80-minute and 120-minute tests come from one candidate post.
- **Capgemini**: the official site lists the five fresher steps but not what is inside each
  test.
- Salary figures were left out of the data on purpose; they change every year.

## Places where our answer differs from the source, and other review notes

- **TCS, mean proportional question**: the source marks 4/35; our calculation with the
  numbers as printed gives **2/35**. Stored with our answer and a note in `working`.
- **Accenture, "second smallest element"**: the candidate's example says the output for
  `[1, 3, 1, 2, 5, 0]` is 2, but the second smallest value is 1. Stored as unverified with a
  note in `working`.
- **Capgemini, `f(int &x, int c)` question**: the expected answer 6561 depends on
  evaluation order; noted in `working`.
- **Infosys, series 14, 17, 22, 29, ?**: stored with the source's answer 40 (prime
  differences); the working explains why 38 is not offered.
- **Accenture, coded-language question**: the source page labels this reasoning format as
  "not asked anymore".

## Skipped, and why

- Talent Battle TCS: equal-instalment loan question (our answer 30.9% is not among the
  options), the ratio question with x, y, z (inconsistent as printed), the divisibility
  question (garbled digits), a syllogism whose stated answer is not logically valid, and
  a preposition question whose stated answer ("in the flowers") is doubtful.
- Talent Battle Wipro: number-pair analogy (stated answer does not fit the stated rule),
  series 1, 4, 18, 48 (two patterns possible), data-sufficiency item whose key conflicts
  with its own explanation, two combinatorics items with ambiguous wording.
- Talent Battle Capgemini: Fibonacci-style output question (stated answer does not match a
  trace of the code), BST height (depends on the height convention), `goto` and
  space-complexity items.
- Talent Battle Infosys and Accenture: pseudocode questions that use an uninitialised
  variable or exist only as images; several networking and cloud MCQs with debatable keys.
- PrepInsta TCS sample set: no clear statement that the questions were reported for TCS,
  and one stated answer is wrong, so the whole set was left out.
- BharatNQT "previous year questions": the page itself says the questions are
  pattern-based practice, not recalled questions, so none were used.
- PrepInsta company pages for Infosys, Wipro, Cognizant and Capgemini: content is behind
  a login.
- Cognizant and Capgemini have no separately sourced reasoning or verbal MCQs; nothing
  was made up to fill the gap.

## Limitations

- Pages were read through an automated fetch tool that returns extracted text. Numbers and
  options were checked for internal consistency by recomputing every answer, but the
  trainer should open the `source_url` for a sample of questions before approving.
- Older candidate posts describe older test formats; check `year_reported`.
- HR and technical "answers" are short answer frameworks for a fresher, written by us.
  They are guidance, not the only correct answer.
- No student or user data was used anywhere in this research.
