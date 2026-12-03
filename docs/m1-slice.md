# M1 — the 20-hadith vertical slice

What this slice is: twenty Bukhari hadiths carried end to end — fetched, split,
segmented into chains, joined to a narrator table, turned into a DAG, and drawn
on one page. It is the reviewable artefact PLAN §5.1 asks for, and it is a
**stop point**: nothing from M2 onward should start before the owner has read
this file and the graphs it produces.

Nothing here grades a hadith. There is no field, label, badge or prompt anywhere
in this slice that says a hadith is authentic or weak.

## The twenty

Reference numbers are the Fath al-Bari / Zuhair Nasir sequence, which is what the
dataset carries as `arabicnumber`.

| ref | cluster | companion | kind | paths in cluster |
|----:|--------:|-----------|------|-----------------:|
| 1 | 1 | عمر بن الخطاب | main | 2 |
| 54 | 1 | عمر بن الخطاب | main | 2 |
| 16 | 2 | أنس بن مالك | main | 2 |
| 21 | 2 | أنس بن مالك | main | 2 |
| 33 | 3 | أبو هريرة | main | 4 |
| 2682 | 3 | أبو هريرة | main | 4 |
| 2749 | 3 | أبو هريرة | main | 4 |
| 6095 | 3 | أبو هريرة | main | 4 |
| 444 | 4 | أبو قتادة الأنصاري | main | 2 |
| 1167 | 4 | أبو قتادة الأنصاري | main | 2 |
| 15 | 5 | أنس بن مالك | tahwil (ح) | 2 |
| 214 | 6 | أنس بن مالك | tahwil (ح) | 2 |
| 41 | 7 | أبو سعيد الخدري | muallaq | 1 |
| 246 | 8 | عبد الله بن عمر | muallaq | 1 |
| 8 | 9 | عبد الله بن عمر | main | 1 |
| 73 | 10 | عبد الله بن مسعود | main | 1 |
| 108 | 11 | أنس بن مالك | main | 1 |
| 109 | 12 | سلمة بن الأكوع | main | 1 |
| 94 | 13 | أنس بن مالك | main | 1 |
| 110 | 14 | أبو هريرة | main | 1 |

Coverage of the diversity the phase asks for:

- **Multiple paths (≥ 3 clusters):** clusters 1, 2, 3 and 4 — four clusters, one
  of them with four independent paths through four different shaykhs of Bukhari.
- **Tahwil (≥ 2):** refs 15 and 214. 214's second branch is printed as
  «قال وحدثنا مسدد», a print artefact the rules must not read as mu'allaq.
- **Mu'allaq (≥ 1):** refs 41 (opens «قال مالك») and 246 (opens «وقال عفان»).
- **Plain connected chain:** refs 8, 73, 94, 109, 110.

Clusters are hand-curated on purpose: matn clustering is M4, and decisions.md D3
says a different Companion makes a different cluster. No two hadiths here share
a matn but differ in Companion, so D3 is not exercised yet.

## What the pipeline did

| stage | result |
|-------|--------|
| `ingest` | 7,589 records fetched from `fawazahmed0/hadith-api@1`; both numbers stored (`refNumber`, `sourceNumber`) |
| `split-isnad` | 20/20 split; **19 clean, 1 flagged** (`ref 108`) |
| `extract-chain` | 22 chains (two tahwil records produce two each); **1 manually corrected** |
| `narrators` | 62 narrator keys cover 73 verbatim forms; **5 flagged** |
| `build-graph` | 14 clusters, 105 nodes, 98 edges, 6 madar nodes, 0 cycles |

### The one case the rules could not do

Ref 108: «حدثنا أبو معمر … عن عبد العزيز، **قال أنس إنه ليمنعني أن أحدثكم
حديثا كثيرا** أن النبي ﷺ قال…». The matn is introduced by Anas speaking, so any
boundary rule that looks for «قال النبي ﷺ» cuts too late and swallows a clause
into the isnad. The splitter flagged it (`isnad_name_has_clause`, confidence
0.55) and `extract-chain` **refused to write it** until a reviewed correction
existed in `data/curated/chain-overrides.json`. That refusal is the behaviour the
project wants: a stage that cannot parse a record stops, it does not guess.

### The five narrator links left flagged

| narrator | why |
|----------|-----|
| مالك بن أبي عامر | the source only says «أبيه»; identified from the parallel chains |
| عمرو بن عامر | several possible bearers of the name |
| عبد الله بن سعيد | several possible bearers of the name |
| سفيان بن عيينة | bare «سفيان»; in 214 the parallel branch points to al-Thawri instead |
| يحيى بن سعيد القطان | bare «يحيى»; identified from the parallel branch |

These are shown in the UI with ⚠ and a banner. They are exactly the cases M3's
entity resolution is supposed to settle with shaykh/tabaqa constraints — not
something this phase should pretend to know.

## How to run it

```bash
pnpm install
pnpm --filter @isnad/pipeline all     # ingest → split → extract → narrators → graph
pnpm dev:web                          # http://localhost:3000/matn/3
pnpm dev:api                          # http://localhost:3001/matns
```

`data/raw/` and `data/out/` are regenerated artifacts and are git-ignored. The
reviewed inputs are committed: `data/curated/slice-20.json` (selection and
clusters), `data/curated/narrators.json` (the narrator table) and
`data/curated/chain-overrides.json` (hand corrections).

## Limitations, stated plainly

- **One independent check of correctness, not two.** The chains were read
  against the source by whoever wrote this slice. Five hadiths deserve a second
  pair of eyes from the owner (below).
- **No mursal case in the slice.** The code path exists (`kind: 'mursal'`, dashed
  edge from the Prophet) and is unit-tested, but no hadith here exercises it.
- **Collective narration is not split.** «حدثنا فلان وفلان» and «أخبره هو ورجال
  من قومه» become one node. Cluster 3's «أبيه» is the same class of problem.
- **`raw_name` keeps its tashkeel.** Verbatim means verbatim (D4); the readable
  form lives in the narrator table as `canonicalName`.
- **Clusters are hand-made for this slice.** Their ids are stable but they are
  not the output of the clustering stage.

## What the owner is asked to review

1. The selection itself: are these twenty worth showing first, and is any of them
   a bad representative of its kind?
2. The split of the nineteen clean records — spot-check refs 1, 33, 214, 41, 246.
3. Ref 108's manual correction in `data/curated/chain-overrides.json`.
4. The five flagged narrator links, and the decision to leave them flagged rather
   than pick a candidate.
5. The DAG direction and the madar marking, on clusters 1, 3 and 5.
6. Whether the madar rule (`out-degree ≥ 2`, see decisions.md D10) matches the
   scholarly intuition of مدار الحديث.
