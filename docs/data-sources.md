# Data sources

Audited 2026-12-03 for the Phase 1 vertical slice and the later rijal stage.
Every row states its license explicitly; anything unclear is called out rather
than assumed.

## Hadith texts — recommendation

**Use `fawazahmed0/hadith-api`, pinned to the `@1` release.**

| | |
|---|---|
| License | **Unlicense** (public domain) |
| Format | JSON over CDN, pinned version |
| Size | Bukhari ≈ 9.4 MB, Muslim ≈ 8.3 MB |
| Arabic | Fully vocalised (tashkeel) |
| Bukhari numbering | `1..7563` — the required reference sequence |
| Muslim numbering | `arabicnumber` is a **string** with decimal suffixes (`"8.01"`, `"222.02"`) — Abd al-Baqi numbering; `hadithnumber` is Dar al-Salam `1..7563` |

**Caveat, recorded honestly:** the dataset owner does not document where the
text came from; its `References.md` lists `sunnah.com` among sources, and
sunnah.com's terms forbid scraping and mass reproduction. Treat this as a
**terms-of-service risk** to be resolved before redistribution — not as a
license violation, since the dataset itself is public domain.

## Rejected for Phase 1

| Dataset | Why not |
|---|---|
| `AhmedBaset/hadith-json` | No LICENSE at all (GitHub reports `license: null`), and its Bukhari numbering is broken/legacy (open issue since 2025-09-30, unanswered). |

## Numbering traps

| Book | Sequence | Count | Note |
|---|---|---|---|
| Bukhari | Fath al-Bari / Zuhair Nasir = Abd al-Baqi | 7,563 (with repeats) | Zuhair Nasir reproduces the Sulṭāniyya print *with* Abd al-Baqi numbering |
| Bukhari | Classical count (Ibn al-Salah / al-Nawawi) | 7,275 | The source of the common 7275-vs-7563 confusion |
| Bukhari | Mustafa al-Bagha edition | 7,124 | **Do not use** — different sequence |
| Muslim | Abd al-Baqi | 3,033 (without repeats) + `.01/.02` suffixes | The reference sequence |
| Muslim | Dar al-Salam (sequential) | 7,563 | What sunnah.com shows as `hadithNumber`; **not** the reference sequence |

Storing a single number per hadith silently mixes Dar al-Salam's 7,563 for
Muslim with Abd al-Baqi's 3,033, and every chain then points at the wrong hadith.

## Rijal (Phase 3) — to be finalised

Candidate corpora: Tahdhib al-Kamal, Taqrib al-Tahdhib, Siyar A'lam al-Nubala',
Tarikh al-Islam, via OpenITI (mARkdown) or archive.org scans. License and
coverage per source still need the same audit treatment before M3; nothing here
is assumed available.
