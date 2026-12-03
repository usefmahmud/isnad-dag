import { FILLER_SURFACES, LINK_SURFACES, SAMA_SURFACES } from '@isnad/shared';

/**
 * Few-shot boundary prompt (v1) built from gold rows.
 *
 * The offsets prompt states the convention in prose and still gets the hard
 * cases wrong: the model reads «قال» after the last narrator as the start of the
 * matn, or keeps the whole reporting frame out of the isnad. Prose cannot carry
 * that distinction; a handful of worked examples of exactly those shapes can.
 *
 * The convention itself, as the gold set applies it (decisions.md D15):
 *
 * - the isnad ends after the last narrator's slot, trailing honorific included;
 * - after that slot the isnad absorbs the *reporting frame*: «قال / يقول /
 *   قالت», «قلت», a clause of the shape «أن رجلا سأل رسول الله ﷺ», and the
 *   opening quote «"» of the quoted speech;
 * - the matn starts at the first word of the narrated *content*: the question,
 *   the answer, the story's first verb;
 * - a «قال» that introduces an aside about the narrator («قال ـ وهو يحدث عن
 *   فترة الوحى ـ») is content, not frame.
 *
 * No chain extraction here: chains have their own stage and prompt, and asking
 * for them doubles the answer length for no boundary gain. The model returns one
 * number (the offset), one hint (the matn's first words) and the last narrator,
 * and the code cuts the original string.
 */

export const FEWSHOT_PROMPT_VERSION = 2;

export interface FewshotExample {
  hadithId: string;
  arabicText: string;
  /** Character offset where the matn starts. */
  matnStart: number;
  /** How many words of the matn to quote in the example answer. */
  hintWords?: number;
}

/** First `count` words of `text`, verbatim. */
export function firstWords(text: string, count: number): string {
  return text.trim().split(/\s+/).slice(0, count).join(' ');
}

export function exampleAnswer(example: FewshotExample): string {
  const matn = example.arabicText.slice(example.matnStart).trim();
  const hint = firstWords(matn, example.hintWords ?? 7);
  return JSON.stringify({
    results: [
      {
        ref_number: example.hadithId,
        matn_start_offset: example.matnStart,
        matn_start_hint: hint,
        last_narrator: lastNarratorOf(example.arabicText.slice(0, example.matnStart)),
        confidence: 0.95,
      },
    ],
  });
}

/**
 * Last narrator of an isnad prefix: the name before the trailing frame words.
 * Only used to shape the example answer, never to decide a real boundary.
 */
export function lastNarratorOf(isnadPrefix: string): string {
  const cleaned = isnadPrefix
    .replace(/\s+/g, ' ')
    .replace(/["'»«،.:؛]/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter(Boolean);
  const frame = new Set([
    // Terms come from the lexicon, never from a second list in a stage (the
    // single-source-of-truth test fails a re-declared one).
    ...SAMA_SURFACES,
    ...LINK_SURFACES,
    ...FILLER_SURFACES,
    // Words that close the handover to the Prophet ﷺ but are not terms.
    'قلت',
    'رسول',
    'الله',
    'النبي',
    'صلى',
    'عليه',
    'وسلم',
    'رضي',
    'عنه',
    'عنهما',
  ]);
  let end = words.length;
  while (end > 0 && frame.has((words[end - 1] as string).replace(/[^\u0621-\u064a]/g, ''))) {
    end -= 1;
  }
  return words.slice(Math.max(0, end - 6), end).join(' ');
}

export const CONVENTION_RULES = `قواعد الحد (إسناد / متن) — التزم بها حرفيًا:

1. الإسناد يبدأ من أول كلمة في الحديث، وينتهي **بعد** آخر راوٍ مذكور مع لقبه إن وُجد («رضي الله عنه»، «صلى الله عليه وسلم»).
2. بعد آخر راوٍ يبتلع الإسنادُ **إطار الرواية** لا المتن: «قال» / «يقول» / «قالت»، و«قلت»، وجملة من نوع «أن رجلاً سأل رسول الله ﷺ»، وعلامة التنصيص «"» التي تفتح الكلام المنقول.
3. المتن يبدأ من **أول كلمة من المضمون المنقول**: السؤال نفسه، أو الجواب، أو أول فعل في القصة.
   - «...عن عبد الله بن عمرو، أن رجلاً سأل رسول الله ﷺ ⟂ أي الإسلام خير قال "..."» ← الإطار في الإسناد، والسؤال في المتن.
   - «...عن سفيان الثقفي، قال قلت يا رسول الله ⟂ قل لي في الإسلام قولاً» ← الإطار في الإسناد، والطلب في المتن.
   - «...عن جرير بن عبد الله، يقول ⟂ يوم مات المغيرة بن شعبة قام فحمد الله» ← «يقول» من الإسناد، والقصة من المتن.
4. «قال» التي تفتح كلامًا وصفياً عن الراوي نفسه (بين شرطتين أو بعدها وصف) **متن** لا إطار: «...عن جابر بن عبد الله الأنصاري، ⟂ قال ـ وهو يحدث عن فترة الوحى ـ».
5. تفسير الصحابي للآية متن: «...عن ابن عباس، ⟂ في قوله تعالى {لا تحرك به لسانك}».
6. علامة التنصيص «"» التي تفتح كلام النبي ﷺ تُترك مع الإسناد، فيبدأ المتن بعدها.
7. عبارة التسليم إلى النبي ﷺ كلها من الإسناد: «قال رسول الله ﷺ»، «أن النبي ﷺ»، «أن رسول الله ﷺ»، «سمعت رسول الله ﷺ يقول»، «كان النبي ﷺ»، وكذلك «فقال» أو «يقول» الملتصقة بلقبه. المتن يبدأ بالكلام أو الفعل الذي بعدها («يتوضأ»، «أقسم»، «نهى»، «صلى على قبر»).
8. إن كانت الكلمة الأولى بعد آخر راوٍ تسمّي شخصًا جديدًا (صحابيًا آخر) فاعلاً في القصة، فهي **متن**: «...عن عائشة أم المؤمنين ـ رضى الله عنها ـ ⟂ أن الحارث بن هشام ـ رضى الله عنه ـ سأل رسول الله ﷺ». أما إن كان الفاعل مبهمًا («أن رجلاً سأل رسول الله ﷺ») فالجملة إطار ويبقى في الإسناد.
9. التحويل «ح» يقسم الإسناد إلى فروع، والحد هو نهاية **آخر** فرع (لا نهاية الفرع الأول)، وكل الفروع إسناد.
10. الإسناد المعلّق (يبدأ بـ«قال فلان» أو «وقال فلان» بلا صيغة سماع من شيخ المصنف) حدُّه كأي إسناد: ينتهي عند آخر راوٍ، ويبقى الإطار معه.
11. الشرطة «ـ» أو «—» ليست حدًّا بذاتها: هي اعتراض تحريري داخل الجملة، والحد يتبع موضع نهاية الإسناد الحقيقي.
12. matn_start_offset = رقم الحرف (0 = أول حرف في النص) لأول حرف من المتن في النص **كما هو مكتوب** بالحركات. matn_start_hint = أول 5 إلى 7 كلمات من المتن منسوخة حرفيًا. last_narrator = اسم آخر راوٍ كما هو مكتوب.`;

export function buildFewshotSystemPrompt(examples: readonly FewshotExample[]): string {
  const header = `أنت محرر أسانيد حديثية عربي دقيق. مهمتك الوحيدة: تحديد الموضع الذي ينتهي عنده الإسناد ويبدأ المتن.

أعد JSON فقط بالشكل:
{"results":[{"ref_number":"<المعرّف كما وصل>","matn_start_offset":0,"matn_start_hint":"...","last_narrator":"...","confidence":0.0,"note":""}]}

${CONVENTION_RULES}

عدد عناصر results = عدد الأحاديث المدخلة، بنفس الترتيب ونفس ref_number. لا تُعد كتابة الإسناد ولا المتن، ولا تُرسل إلا الحقول المطلوبة.`;

  const blocks = examples.map((example, index) => {
    return `### مثال ${index + 1} (${example.hadithId})
النص:
${example.arabicText}

الجواب:
${exampleAnswer(example)}`;
  });

  return `${header}\n\nأمثلة محلولة (من الذهب البشري، بنفس الاتفاقية):\n\n${blocks.join('\n\n')}`;
}
