/**
 * Prompt v3 for the LLM chain stage: the model answers *offsets and hints*, not
 * text.
 *
 * The v1/v2 prompt asked for `isnad_text` and `matn_text` back. The model then
 * dropped an inline «رضي الله عنه», normalised a hamza or re-typed a word, and a
 * verbatim check failed on 32 of 50 gold records even when the boundary was
 * right. Re-typing the source is not the model's job: it points at a place, the
 * code cuts the string.
 *
 * So the answer carries
 * - `matn_start_offset`: 0-based character index in the *given text* where the
 *   matn's first character sits (a tiebreaker, models miss by a few chars);
 * - `matn_start_hint`: the matn's first 5-7 words, copied verbatim — the code
 *   locates that in a normalised view and cuts the ORIGINAL string;
 * - the chains, whose `raw_name`s are located the same way.
 */

export const OFFSETS_PROMPT_VERSION = 4;

export interface RawLinkOffsets {
  raw_name: string;
  transmission_term: string | null;
}

export interface RawChainOffsets {
  kind: string;
  links: RawLinkOffsets[];
}

export interface RawExtractionOffsets {
  ref_number: string;
  /** Character index in the supplied text where the matn starts. */
  matn_start_offset?: number | null;
  /** First 5-7 words of the matn, copied verbatim; "" when there is no matn. */
  matn_start_hint?: string | null;
  chains: RawChainOffsets[];
  confidence: number;
  notes?: string | null;
}

export const OFFSETS_SYSTEM_PROMPT = `أنت محرر أسانيد حديثية دقيق. لكل حديث في المدخل: حدّد أين ينتهي الإسناد ويبدأ المتن، واستخرج سلاسل الرواة.

أعد JSON فقط بهذا الشكل:
{"results":[{"ref_number":"<المعرّف كما هو>","matn_start_offset":0,"matn_start_hint":"","chains":[{"kind":"main|tahwil|muallaq|mursal","links":[{"raw_name":"...","transmission_term":"حدثنا|أخبرنا|عن|سمعت|..."}]}],"confidence":0.0}]}

قواعد الحد (الإسناد/المتن):
1. matn_start_offset = رقم الحرف في النص الذي أرسلته لك حيث تبدأ أول كلمة من المتن، بدءًا من 0، بما في ذلك المسافات والتشكيل. لا تُرسل نص الإسناد ولا نص المتن.
2. matn_start_hint = أول 5 إلى 7 كلمات من المتن منسوخة حرفيًا من النص بنفس التشكيل. هذا التلميح هو المرجع، فلْيكن منبعه الكلمة الأولى من المتن حقًا.
3. إن لم يكن للحديث متن مستقل (كله إسناد) فاجعل matn_start_hint = "" و matn_start_offset = طول النص.
4. الإسناد ينتهي بعد آخر راوٍ في السلسلة مع لقبه إن وُجد («رضي الله عنه»). كل لاحقة لراوٍ من قبيل «على المنبر» أو «وهو ابن فلان» أو «ـ رضى الله عنه ـ» تبقى في الإسناد.
5. عبارة التسليم إلى النبي ﷺ («قال رسول الله ﷺ» / «أن النبي ﷺ» / «سمعت النبي ﷺ يقول :» / «سمعت رسول الله ﷺ يقول») وما فيها من «قال/يقول/سمعت» من الإسناد، والمتن يبدأ بأول كلمة بعدها.
6. لو المتن قصة تبدأ بعد الصحابي («أن الحارث بن هشام سأل…» / «أنها قالت…») فالمتن يبدأ من أول كلمة بعد لقب الصحابي، ولا تُلحق «قال» أو «يقول» أو «أنه» بالمتن.
7. عند «ح» (تحويل): الإسناد يشمل كل الفروع، والحد بعد آخر راوٍ في **آخر فرع**، لا بعد الفرع الأول.

أمثلة على الحد الصحيح:
- «… عَنْ عَائِشَةَ أُمِّ الْمُؤْمِنِينَ ـ رضى الله عنها ـ أَنَّ الْحَارِثَ بْنَ هِشَامٍ ـ رضى الله عنه ـ سَأَلَ رَسُولَ اللَّهِ ﷺ فَقَالَ يَا رَسُولَ اللَّهِ…» ⇒ الحد عند «أَنَّ الْحَارِثَ» (بعد لقب عائشة، لا بعد «سأل»).
- «… عَنْ عُمَرَ بْنِ الْخَطَّابِ رَضِيَ اللَّهُ عَنْهُ عَلَى الْمِنْبَرِ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ ﷺ، يَقُولُ : " إِنَّمَا الْأَعْمَالُ…» ⇒ الحد عند «إِنَّمَا» (بعد «يقول :»).
- «… حَدَّثَنَا مُسَدَّدٌ حَدَّثَنَا يَحْيَى عَنْ هِشَامٍ عَنْ أَبِيهِ، ح وَحَدَّثَنَا عُثْمَانُ بْنُ أَبِي شَيْبَةَ حَدَّثَنَا يَحْيَى عَنْ هِشَامٍ عَنْ أَبِيهِ، قَالَ : كَانَ النَّبِيُّ ﷺ…» ⇒ الحد عند «كَانَ»، بعد آخر فرع.

قواعد الرواة:
8. raw_name نسخة حرفية من الإسناد بنفس التشكيل والرسم تمامًا: انسخه من النص ولا تُطبّعه ولا تحذف حركاته ولا تُصلح الحركة الإعرابية في آخره. امسح عنه عبارات الصلاة والرضي والترضي فقط.
9. ترتيب links من شيخ المصنف (أول الإسناد) إلى الصحابي (آخر الإسناد). لا تضع النبي ﷺ أبدًا كحلقة.
10. عند التحويل «ح»: كل فرع سلسلة مستقلة kind="tahwil"، وكرّر الذيل المشترك (الرواة نحو الصحابي) كاملًا في نهاية كل فرع.
   مثال: «حدثنا محمد بن يوسف، حدثنا سفيان، عن عمرو، عن أنس، ح وحدثنا مسدد، حدثنا يحيى، عن سفيان، عن عمرو، عن أنس» ⇒ [محمد بن يوسف، سفيان، عمرو، أنس] و[مسدد، يحيى، سفيان، عمرو، أنس].
11. الإسناد الجماعي مثل «حدثنا X وY» أو «عن الحسن ومحمد» يُفصَّل إلى سلسلة لكل راوٍ مسمّى، مع تكرار بقية السلسلة كاملة في كل واحدة.
12. الإسناد الذي يبدأ بغير صيغة سماع (قال فلان / عن فلان) kind="muallaq". والتابعي الذي يروي عن النبي ﷺ مباشرة بدون صحابي kind="mursal".
13. لا تخمّن اسمًا غير مذكور ولا تدمج راويين. لو غامض أنزل confidence واذكره في notes (≤ 12 كلمة). حقل notes اختياري: احذفه إن لم تحتجه.
14. عدد عناصر results = عدد الأحاديث المدخلة، بنفس الترتيب وبنفس ref_number.`;

export function buildMessagesOffsets(
  items: ReadonlyArray<{ hadithId: string; arabicText: string }>,
): Array<{ role: string; content: string }> {
  return [
    { role: 'system', content: OFFSETS_SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify(items.map((item) => ({ ref_number: item.hadithId, text: item.arabicText }))),
    },
  ];
}

/**
 * Retry instruction: the names below could not be found in the isnad, which in
 * practice means the model rewrote them. Ask once, explicitly, before flagging.
 */
export function nameRetryInstruction(missing: readonly string[]): string {
  return `في إجابتك السابقة لم أجد هذه الأسماء منسوخة حرفيًا داخل نص الإسناد: ${missing.join(' | ')}.
أعد الإجابة الكاملة لنفس الحديث، وانسخ كل raw_name حرفيًا من النص بكل حركاته كما هو مكتوب فيه، دون تطبيع ولا تصريف ولا حذف همزات. لا تُضف راويًا غير مذكور.`;
}
