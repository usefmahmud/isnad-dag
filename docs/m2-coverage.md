# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | 14931 حديث |
| فصل الإسناد/المتن (rules v9) | ✅ كامل، مع تعليم | 14931 صف · 467 معلَّم |
| استخراج السلاسل (LLM v2 على حد القواعد) | ✅ مُقفل | 14925 سجل · 21387 سلسلة · 103558 رابط |
| أحاديث بلا إسناد مستخرج (تصنيف نهائي) | ✅ | 6 في `data/out/no-isnad.json` |
| توسيع الإسناد الجماعي | ✅ | داخل LLM v2 |
| تحويل (ح) + groupId | ✅ | 4395 سلسلة |
| معلّق (muallaq) | ✅ | 323 سلسلة |
| مرسل (mursal) | ⚠️ ما يقرره النموذج فقط | 12 سلسلة |
| ربط الرواة (M3) | ⛔ خارج M2 | — |
| تجميع المتون (M4) | ⛔ خارج M2 | — |
| تكلفة التشغيل | ✅ مقيسة من الـledger | $3.3632 billed |

## كيف يُعاد التوليد

```bash
pnpm --filter @isnad/pipeline ingest -- --corpus
pnpm --filter @isnad/pipeline split-corpus
pnpm --filter @isnad/pipeline exec tsx src/extract-chain-llm.ts --all --boundary rules --batch-size 8 --concurrency 4 --cost-cap 12 --ledger ../../data/out/llm-usage-full.json
pnpm --filter @isnad/pipeline exec tsx src/eval-split.ts --splits ../../data/out/split.jsonl --output ../../data/out/eval-split-production.json
pnpm --filter @isnad/pipeline exec tsx src/eval-chain-llm.ts --predictions ../../data/out/chains-llm.jsonl --splits ../../data/out/split.jsonl --gold ../../data/gold/gold-50.jsonl --output ../../data/out/eval-chains-llm-production.json
pnpm --filter @isnad/pipeline report:production
```

كل مرحلة تكتب manifest في `data/out/manifests/` بهاش المدخلات وعدد الصفوف؛ إعادة
التشغيل بنفس المدخلات تعيد استخدام المخرَج، والتشغيل المقطوع يستأنف من الكاش.
