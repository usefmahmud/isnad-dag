# خطة مشروع: خريطة الأسانيد (Isnad DAG) للبخاري ومسلم

> موجّه للـ coding agent. نفّذ المراحل بالترتيب، ولا تنتقل لمرحلة قبل ما تحقق شروط القبول (Acceptance) بتاعتها. لو قرار مش واضح، اسأل المستخدم أو سجّله في `docs/decisions.md`.

## 0. الهدف

موقع يعرض قائمة متون البخاري ومسلم. لما المستخدم يختار متن، يظهر **DAG** لكل طرق الحديث من النبي ﷺ لحد شيوخ البخاري/مسلم، بحيث الفروع تتلاقى عند الرواة المشتركين (مدار الحديث).

**مهم:** الشكل DAG مش شجرة. نفس الراوي = عقدة واحدة مهما تعددت الطرق اللي بتعدّي عليه.

**مبدأ الأمانة العلمية:** الأداة بتعرض الطرق فقط، ولا تحكم على صحة الحديث أو ضعفه. أي ربط غير مؤكد لازم يتعلّم في الواجهة.

## 1. Stack المقترح

| الطبقة | الاختيار |
|---|---|
| Monorepo | pnpm workspaces: `apps/web`, `apps/api`, `packages/pipeline`, `packages/shared` |
| DB | PostgreSQL + `pgvector` |
| ORM | Drizzle أو Prisma |
| API | NestJS أو Hono (TypeScript) |
| Web | Next.js + TypeScript + Tailwind + shadcn/ui |
| Graph UI | React Flow + ELK.js (layered layout) |
| Pipeline | TypeScript scripts (أو Python لو محتاج مكتبات NLP) |
| LLM | structured output بـ JSON Schema (Zod) |
| Embeddings | bge-m3 أو multilingual-e5 |
| Tests | Vitest + gold-set evaluation scripts |

## 2. هيكل المشروع

```
isnad-dag/
├─ apps/
│  ├─ web/            # Next.js
│  └─ api/            # REST API
├─ packages/
│  ├─ pipeline/       # ingest, parse, resolve, cluster, build-graph
│  └─ shared/         # Zod schemas + types
├─ data/
│  ├─ raw/            # المصادر الخام (لا تُعدَّل)
│  ├─ gold/           # التقييم اليدوي
│  └─ out/            # مخرجات كل مرحلة (JSONL)
├─ docs/
│  ├─ decisions.md
│  └─ definitions.md  # تعريفات: متن، طريق، متابعة، شاهد
└─ PLAN.md
```

كل مرحلة في الـ pipeline بتقرأ JSONL وتكتب JSONL (idempotent، وتقدر تعيد تشغيلها).

## 3. تعريفات لازم تتثبت قبل الكود (`docs/definitions.md`)

1. **Hadith record**: حديث واحد بترقيم واحد في كتاب واحد.
2. **Chain (طريق)**: سلسلة رواة واحدة. الحديث الواحد ممكن له أكتر من chain (بسبب التحويل ح).
3. **Matn cluster**: مجموعة أحاديث بنفس المعنى/اللفظ تقريباً، ولها نفس الصحابي الراوي. قرار مطلوب: هل حديث بنفس المتن بصحابي مختلف cluster منفصل (شاهد) ولا نفس الـ cluster؟ **الافتراضي المقترح:** cluster منفصل لكل صحابي، وعلاقة "شاهد" بين الـ clusters.
4. **ترقيم مرجعي واحد**: بخاري = فتح الباري/ترقيم محمد زهير الناصر. مسلم = ترقيم محمد فؤاد عبد الباقي. لا تخلط.
5. **اتجاه الـ DAG**: من النبي ﷺ (الجذر) لأسفل لحد شيخ المصنف، وبعدين المصنف نفسه كعقدة نهائية.

## 4. Data Model (Postgres)

```sql
CREATE TABLE narrators (
  id            serial PRIMARY KEY,
  canonical_name text NOT NULL,
  kunya         text,
  nisba         text,
  birth_year_h  int,
  death_year_h  int,
  tabaqa        int,          -- الطبقة
  is_companion  boolean DEFAULT false,
  bio_ref       text          -- مرجع الترجمة
);

CREATE TABLE narrator_aliases (
  narrator_id int REFERENCES narrators(id),
  alias text NOT NULL,
  normalized_alias text NOT NULL
);
CREATE INDEX ON narrator_aliases(normalized_alias);

CREATE TABLE hadiths (
  id serial PRIMARY KEY,
  book text NOT NULL,                -- 'bukhari' | 'muslim'
  number text NOT NULL,
  arabic_text text NOT NULL,
  isnad_text text,
  matn_text text,
  matn_normalized text,
  embedding vector(1024),
  cluster_id int,
  UNIQUE (book, number)
);

CREATE TABLE matn_clusters (
  id serial PRIMARY KEY,
  title text,
  companion_id int REFERENCES narrators(id),
  representative_hadith_id int REFERENCES hadiths(id)
);

CREATE TABLE chains (
  id serial PRIMARY KEY,
  hadith_id int REFERENCES hadiths(id),
  kind text NOT NULL   -- 'main' | 'tahwil' | 'muallaq' | 'mursal'
);

CREATE TABLE chain_links (
  chain_id int REFERENCES chains(id),
  position int NOT NULL,             -- 0 = شيخ المصنف ... آخر واحد = الأقرب للنبي ﷺ
  narrator_id int REFERENCES narrators(id),
  raw_name text NOT NULL,            -- الاسم كما ورد في النص
  transmission_term text,            -- حدثنا/أخبرنا/عن/سمعت...
  confidence real NOT NULL DEFAULT 1.0,
  needs_review boolean DEFAULT false,
  PRIMARY KEY (chain_id, position)
);
```

الـ edges **مش جدول أصلي**، بتتحسب من `chain_links` (كل راويين متجاورين) وتتجمع على مستوى الـ cluster. ممكن تعمل materialized view `cluster_edges(cluster_id, from_narrator, to_narrator, hadith_ids[], terms[])`.

## 5. المراحل

### المرحلة 1: Vertical Slice (20 حديث من البخاري)

**الهدف:** تشوف DAG شغال على صفحة واحدة من الأول للآخر، حتى لو الـ data مش مثالية.

المهام:
1. اختار 20 حديث متنوعين (فيهم حديث بطرق متعددة، وحديث فيه تحويل، وحديث معلّق).
2. حمّل النصوص من dataset جاهز (hadith-json أو sunnah.com export) في `data/raw/`. راجع الرخصة وسجّلها في `docs/decisions.md`.
3. اكتب سكربت `split-isnad` يفصل الإسناد عن المتن (rules أولاً، ثم LLM).
4. اكتب `extract-chain` (LLM بـ JSON schema، القسم 6) واكتب الـ narrators يدوياً/نصف يدوي.
5. ابنِ `build-graph` ينتج `{nodes, edges}`.
6. صفحة `apps/web` بسيطة بـ React Flow + ELK تعرض الـ JSON.

**Acceptance:**
- الـ 20 حديث كلهم بيظهروا كـ DAG صح، والراوي المشترك عقدة واحدة.
- مراجعة يدوية لـ 5 أحاديث على الأقل تطابق المصدر.

### المرحلة 2: Isnad Parsing على الكتابين كاملين

1. Rules-based splitter: ابحث عن أنماط التحمل (`حدثنا`، `أخبرنا`، `أنبأنا`، `سمعت`، `عن`، `قال`) وعلامة التحويل `ح`، والنهاية عند `قال رسول الله`/`عن النبي ﷺ` وما يشبهها.
2. للحالات اللي الـ rules تفشل فيها (confidence منخفض) استخدم LLM بـ structured output.
3. خزّن كل chain مع `raw_name` لكل حلقة قبل أي entity resolution.
4. تعامل مع:
   - **التحويل (ح):** كل جزء من الإسناد = chain منفصل بيشترك في الجزء المتبقي.
   - **المعلّقات:** `kind='muallaq'`، حلقات من أول المحذوف.
   - **المراسيل:** `kind='mursal'`.
   - **الإسناد الجماعي** (مثل: "حدثنا فلان وفلان")، وده بيتحول لـ chains متعددة.

**Acceptance:** على الـ gold set (القسم 7) دقة فصل الإسناد ≥ 97% وتقطيع الرواة ≥ 95%.

### المرحلة 3: قاعدة الرواة و Entity Resolution (أصعب مرحلة)

1. ابنِ `narrators` من مصادر الرجال (تهذيب الكمال، تقريب التهذيب، سير أعلام النبلاء من OpenITI). خزّن الأسماء والكنى والأنساب والوفيات والطبقات.
2. طبّع الأسماء: إزالة التشكيل، توحيد الألف/الياء/التاء المربوطة، فصل (ابن/أبو/النسبة)، وبناء `narrator_aliases`.
3. لكل `raw_name` في chain اعمل **candidate generation** بالـ aliases (exact + fuzzy)، وبعدين **filtering** بالقيود:
   - الراوي موجود في قائمة شيوخ الراوي اللي قبله في الإسناد (علاقة شيخ/تلميذ في كتب الرجال).
   - تواريخ الوفاة والطبقة منطقية (التلميذ بعد الشيخ بشكل معقول).
   - الصحابي لازم يكون `is_companion=true` في آخر الإسناد.
4. لو مرشح واحد فقط بعد الفلترة: اربط بـ confidence عالي. لو أكتر: اطلب من LLM الاختيار مع إعطائه السياق (الراوي قبله وبعده وسنة وفاتهم). لو لسه غامض: `needs_review=true`.
5. واجهة مراجعة بسيطة (صفحة admin) تعرض الحالات `needs_review` وتسمح بالاختيار اليدوي، والقرارات تتخزن وتتحول لـ training/eval data.

**Acceptance:** على الـ gold set دقة الربط ≥ 95% للحالات اللي confidence > 0.8، ونسبة `needs_review` معروفة ومقاسة.

### المرحلة 4: Matn Clustering

1. طبّع المتن (إزالة التشكيل، توحيد الحروف، حذف صيغ الإسناد).
2. احسب embeddings (bge-m3) وخزّنها في `pgvector`.
3. Clustering: ابدأ بالتجميع داخل نفس الصحابي (من آخر الإسناد) عشان تقلل الضجيج، وبعدين استخدم HDBSCAN أو agglomerative بـ threshold على cosine similarity. قارن بتحفة الأشراف كـ ground truth لعينة.
4. الحدود القريبة (similarity بين threshold-ε و threshold+ε) تتحول لـ review queue.
5. اختار `representative_hadith_id` لكل cluster وعنوان قصير (ممكن يتولّد بـ LLM ويتراجع).
6. أنشئ علاقة `شاهد` بين clusters اللي نفس المتن بصحابي مختلف (جدول `cluster_relations`).

**Acceptance:** على عينة محكّمة يدوياً (≥ 100 حديث) precision/recall للـ clustering ≥ 90%.

### المرحلة 5: Graph Builder

دالة `buildGraph(clusterId)`:
1. اجمع كل `chain_links` للأحاديث في الـ cluster.
2. العقد: النبي ﷺ (جذر ثابت)، كل `narrator_id` مميز، والمصنف (البخاري/مسلم) كعقدة نهائية.
3. الـ edges: لكل chain، من آخر راوٍ ← للي قبله ... ← للمصنف. ادمج الـ edges المتكررة وخزّن `hadith_ids[]` و`terms[]` وأقل `confidence`.
4. تحقق إن الـ graph **acyclic** (وإلا سجّل خطأ بيانات، غالباً entity resolution غلط).
5. علّم: `kind` للـ edge (متصل / معلّق / مرسل)، وعقد المدار (in-degree أو out-degree ≥ 2 عند مستوى معيّن).

**Output shape:**
```ts
type GraphResponse = {
  clusterId: number;
  title: string;
  nodes: {
    id: string;                // "n:123" | "root:prophet" | "src:bukhari"
    label: string;
    tabaqa?: number;
    isCompanion?: boolean;
    isMadar?: boolean;
    needsReview?: boolean;
  }[];
  edges: {
    from: string;
    to: string;
    hadithIds: number[];
    terms: string[];
    kind: 'connected' | 'muallaq' | 'mursal';
    confidence: number;
  }[];
};
```

### المرحلة 6: الـ API

- `GET /matns?q=&book=&page=&limit=`: قائمة الـ clusters مع عنوان ومعاينة ورقم الحديث.
- `GET /matns/:clusterId`: تفاصيل الـ cluster وأحاديثه (بالنص الكامل لكل رواية).
- `GET /matns/:clusterId/graph`: الـ `GraphResponse`.
- `GET /narrators/:id`: ترجمة مختصرة + الشيوخ والتلاميذ + الأحاديث اللي في الكتابين.
- `GET /search?q=`: بحث نصي (Postgres FTS على `matn_normalized`) + semantic (pgvector).
- Cache على `/graph` (النتيجة ثابتة).

### المرحلة 7: الواجهة

1. **صفحة القائمة:** بحث، فلتر الكتاب، pagination، كل عنصر فيه معاينة المتن وعدد الطرق.
2. **صفحة المتن:** الـ graph في الأعلى، وتحته نصوص الروايات.
3. **الـ Graph (React Flow + ELK):**
   - layout: `elk.layered`، اتجاه `DOWN`، النبي ﷺ فوق.
   - لون العقدة حسب الطبقة، شكل مميز للصحابي وللمدار.
   - سُمك الـ edge حسب `hadithIds.length`، وخط متقطع للمعلّق/المرسل.
   - hover/click على راوٍ: panel بالترجمة المختصرة. click على edge: أرقام الأحاديث وصيغ التحمل.
   - تمييز بصري (أيقونة تحذير) لأي عقدة/edge فيها `needsReview` أو confidence < 0.8.
4. RTL كامل، وخط Amiri أو Noto Naskh Arabic، ودعم dark mode.
5. تنبيه ثابت في الموقع: "الأداة تعرض طرق الحديث فقط ولا تحكم عليه بالصحة أو الضعف."

### المرحلة 8: الجودة والإطلاق

1. CI يشغّل evaluation على الـ gold set عند كل تغيير في الـ pipeline، ويفشل لو الدقة نزلت عن الحد.
2. Logging لحالات الـ `needs_review` والـ cycles.
3. Seed script يبني الداتا كاملة من الصفر (reproducible).
4. Attribution للمصادر والرخص في صفحة "عن المشروع".
5. Performance: graph لـ cluster كبير (50+ عقدة) لازم يتعرض في أقل من ثانية، واستخدم virtualization/lazy-expand لو لزم.

## 6. Prompt وSchema لاستخراج الإسناد

**Zod/JSON Schema:**
```ts
const ChainExtraction = z.object({
  isnad_text: z.string(),
  matn_text: z.string(),
  chains: z.array(z.object({
    kind: z.enum(['main', 'tahwil', 'muallaq', 'mursal']),
    links: z.array(z.object({
      raw_name: z.string(),            // كما ورد حرفياً
      transmission_term: z.string().nullable(),
    })),                               // الترتيب: من شيخ المصنف إلى الأقرب للنبي ﷺ
  })),
  confidence: z.number().min(0).max(1),
  notes: z.string().nullable(),
});
```

**System prompt (مقترح):**
```
أنت أداة استخراج بيانات من نصوص الحديث. مهمتك فصل الإسناد عن المتن وتقطيع
الإسناد إلى سلاسل رواة. لا تحكم على الحديث ولا تُصحّح الأسماء ولا تخمّن.

قواعد:
1. انسخ اسم كل راوٍ حرفياً كما ورد في النص (raw_name) بدون تعديل.
2. سجّل صيغة التحمل بين كل راويين (حدثنا/أخبرنا/عن/سمعت/...) في transmission_term
   الخاصة بالراوي الذي تحمّل بها.
3. لو ورد التحويل (ح) فأنشئ chain لكل فرع، وكرر الجزء المشترك في كل chain.
4. لو كان الإسناد معلّقاً (محذوف الأول) فاجعل kind='muallaq'.
5. لو روى التابعي عن النبي ﷺ مباشرة فاجعل kind='mursal'.
6. الترتيب: من شيخ المصنف ← إلى الأقرب للنبي ﷺ.
7. لو أي جزء غير واضح، خفّض confidence واكتب السبب في notes بدل التخمين.
8. أخرج JSON مطابقاً للـ schema فقط.
```

**Few-shot:** ضمّن 4 أمثلة على الأقل: إسناد بسيط، تحويل، معلّق، مرسل.

## 7. Gold Set والتقييم

- `data/gold/`: 50 حديثاً أولاً، ثم 100، موزعين بين الكتابين ومتنوعين (تحويل، معلّقات، أسماء متشابهة).
- لكل حديث: الفصل الصحيح، سلاسل الرواة بالـ narrator IDs، والـ cluster المرجعي.
- سكربتات قياس: `eval:split`, `eval:chain`, `eval:resolve`, `eval:cluster`، وكل واحد يطبع precision/recall ويفشل تحت الحد.
- الـ gold set يتراجعه شخص مختص قبل ما يتعامل معه كمرجع نهائي.

## 8. مخاطر وحلول

| المخاطرة | الحل |
|---|---|
| تشابه أسماء الرواة (محمد، أحمد، ...) | قيود الشيوخ/التلاميذ والطبقة والوفاة + مراجعة بشرية |
| اختلاف الترقيم بين الطبعات | مرجع واحد مثبّت + جدول mapping لو لزم |
| LLM يهلوس أسماء | `raw_name` حرفي فقط، والربط بالـ ID يتم بخطوة منفصلة ومقيدة بقاعدة الرواة |
| Cycles في الـ DAG | validation + تسجيل كخطأ بيانات |
| رخص النصوص | مراجعة الرخصة قبل أي استخدام وتسجيلها |
| تحميل graph ضخم | pagination/lazy-expand + cache |

## 9. Definition of Done للـ MVP

- البخاري ومسلم كاملين داخل الـ DB.
- ≥ 90% من الأحاديث لها chains مربوطة بـ narrators بـ confidence عالي، والباقي معلّم `needs_review`.
- أي cluster بيفتح DAG صحيح بصرياً (جذر النبي ﷺ، عقد مشتركة، لا cycles).
- Gold-set metrics فوق الحدود المذكورة.
- تنبيه الأمانة العلمية وصفحة المصادر موجودين.

## 10. ترتيب التنفيذ للـ agent

1. أنشئ الـ monorepo وملف `docs/definitions.md` والـ schema.
2. نفّذ المرحلة 1 كاملة وأوقف وانتظر مراجعة المستخدم.
3. بعد الموافقة: المراحل 2 ← 3 ← 4 بالترتيب، مع تشغيل الـ eval بعد كل مرحلة.
4. المراحل 5 ← 6 ← 7 ثم 8.
5. في أي نقطة فيها قرار علمي (تعريف الشاهد، دمج clusters، ربط راوٍ غامض): **لا تقرر لوحدك**، سجّل السؤال ووقّف للمراجعة.
