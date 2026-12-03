# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | 14931 حديث |
| فصل الإسناد/المتن (rules) | ✅ كامل، مع تعليم | 14931 صف · 1813 معلَّم |
| استخراج السلاسل (rules) | ✅ كامل، مع تعليم | 16678 سلسلة · 81365 رابط |
| توسيع الإسناد الجماعي | ✅ | bounded 8 variants |
| تحويل (ح) + groupId | ✅ | 2705 سلسلة |
| معلّق (muallaq) | ✅ | 993 سلسلة |
| مرسل (mursal) | ⚠️ مرشّحات فقط | 0 مؤكد |
| ربط الرواة (M3) | ⛔ خارج M2 | — |
| تجميع المتون (M4) | ⛔ خارج M2 | — |
| LLM fallback | ⛔ لم يُشغّل | 4078 صف في الطابور |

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
