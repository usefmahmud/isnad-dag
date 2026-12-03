# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | 14931 حديث |
| فصل الإسناد/المتن (rules) | ✅ كامل، مع تعليم | 14931 صف · 467 معلَّم |
| استخراج السلاسل (rules) | ✅ كامل، مع تعليم | 16743 سلسلة · 82597 رابط |
| توسيع الإسناد الجماعي | ✅ | bounded 8 variants |
| تحويل (ح) + groupId | ✅ | 3061 سلسلة |
| معلّق (muallaq) | ✅ | 290 سلسلة |
| مرسل (mursal) | ⚠️ مرشّحات فقط | 0 مؤكد |
| ربط الرواة (M3) | ⛔ خارج M2 | — |
| تجميع المتون (M4) | ⛔ خارج M2 | — |
| LLM fallback | ⚠️ مُقاس على 300 (D19) | 1087 صف في الطابور |

## كيف يُعاد التوليد

```bash
pnpm --filter @isnad/pipeline ingest -- --corpus
pnpm --filter @isnad/pipeline split-isnad -- --corpus
pnpm --filter @isnad/pipeline extract-corpus
pnpm --filter @isnad/pipeline eval:split ; pnpm --filter @isnad/pipeline eval:chain
pnpm --filter @isnad/pipeline report:stats
```

كل مرحلة تكتب manifest في `data/out/manifests/` بهاش المدخلات وعدد الصفوف؛ إعادة
التشغيل بنفس المدخلات تعيد استخدام المخرَج بدل إعادة الحساب.
