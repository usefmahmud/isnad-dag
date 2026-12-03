# isnad-dag

Interactive **DAG of hadith transmission chains (isnads)** for Sahih al-Bukhari
and Sahih Muslim: pick a matn, see every path from the Prophet ﷺ down to the
compiler's shaykh, with branches merging at shared narrators (the *madar*).

It is a graph, not a tree — the same narrator is one node no matter how many
paths pass through him.

> The tool shows transmission paths only. It does not grade hadiths as authentic
> or weak. Any uncertain link is flagged in the UI.

See [PLAN.md](PLAN.md) for the full phased plan and `docs/` for definitions and
decisions.
