# Definitions

Working vocabulary for this project. Precision matters here more than anywhere
else: two different readings of "chain" produce two incompatible graphs.

## Hadith record
One hadith as it appears under one number in one book. A record carries its
Arabic text as printed, split into `isnad_text` and `matn_text`, and the two
numbering fields described below.

## Reference numbering
- **Bukhari**: `1..7563`, the Fath al-Bari / Zuhair Nasir numbering. The Zuhair
  Nasir edition reproduces the Sulṭāniyya print *with Muhammad Fuad Abd al-Baqi's
  numbering added*, so these two names refer to the same sequence.
- **Muslim**: `1..3033` in Muhammad Fuad Abd al-Baqi's numbering, with decimal
  suffixes (`.01`, `.02`, …) for combined paths.
- Every record stores **two** numbers: `ref_number` (the reference sequence
  above) and `source_number` (whatever the ingested dataset uses). Storing only
  one silently mixes, for example, Dar al-Salam's 7563 numbers for Muslim with
  Abd al-Baqi's 3033.

## Chain (طريق)
One ordered series of narrators conveying the hadith. A single hadith record may
have several chains.

- **main** — a plain connected chain from the compiler's shaykh to the Companion.
- **tahwil (ح)** — a "conversion": the isnad splits into two or more branches
  that share the remaining (earlier) part. Each branch is its own chain; the
  shared tail is repeated in each so chains stay self-contained.
- **muallaq** — "hanging": the beginning of the isnad (nearest the compiler) is
  omitted. Links start from the first named narrator.
- **mursal** — a Successor (tabi'i) narrates directly from the Prophet ﷺ with no
  Companion in between.

## Chain link
One narrator slot inside a chain, holding the **verbatim name as written**
(`raw_name`, never normalised in place), the transmission term that introduced
him (`حدثنا`, `أخبرنا`, `عن`, `سمعت`, …), the resolved narrator id once entity
resolution runs, a confidence, and a `needs_review` flag.

Position order: position 0 is the compiler's shaykh; the last position is the
narrator closest to the Prophet ﷺ.

## Matn cluster
A set of hadith records whose matn (the text after the isnad) conveys the same
material, sharing the same Companion.

- **Default decision (see decisions.md D3):** the same matn narrated by a
  *different* Companion forms a **separate cluster**, linked to the original by a
  *shahid* (شاهد) relation rather than merged. Merging across Companions would
  erase the very differences the tool exists to show.

## Shahid / mutabi'
- **Shahid (شاهد)**: a hadith from a different Companion supporting the same
  meaning. Modelled as a relation between clusters, not as a shared cluster.
- **Mutabi' (متابع)**: a parallel chain meeting the original at a narrator below
  the Companion. In the graph this is simply a branch that merges into a shared
  node.

## Madar (مدار الحديث)
The narrator at which the paths of a cluster converge — the pivot every route
passes through. In the DAG, a node whose in-degree (or out-degree, depending on
direction) is ≥ 2 at cluster level. Marked `isMadar` in the graph response.

## Graph direction
Root = the Prophet ﷺ at the top; edges flow **downwards** through time to the
compiler's shaykh, and the compiler (Bukhari or Muslim) is the terminal node.
Notice this is the reverse of how the text is written: the reader starts at the
compiler and climbs, the graph starts at the Prophet and descends.

## The graph is a DAG, not a tree
The same narrator is **one node** however many paths pass through him. If a
cycle appears, the cause is almost always an entity-resolution error, not real
history: record it as a data error and stop.
