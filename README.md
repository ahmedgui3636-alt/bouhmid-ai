# بوحميد · شات جيبيتي البوزار

سيت دردشة تونسي 100% (ولد حومة) مخدوم بـ **Node.js** + **Gemini AI** + **Firebase Auth / Firestore**.

## كيفاش تنشرو مجاناً على Render (من غير كارتا)

1. **ارفع مجلّد `bouhmid-site` على GitHub** (repo جديد — public ولا private).
   - **مهمّ:** ما ترفعش `node_modules/` ولا أي ملف `.env`.
2. **ادخل لـ [render.com](https://render.com)** وسجّل حساب مجاني بـ **GitHub** (ما يطلبش كارتا).
3. اضغط **New + → Blueprint** (ولا **Web Service**) واختار الـ repo متاعك.
   - Render يقرأ [render.yaml](./render.yaml) وحدو:
     - Runtime: **Node**
     - Plan: **Free**
     - Build Command: *(فارغ — الملفات حاضرة!)*
     - Start Command: `node server.js`
     - Health Check Path: `/healthz`
4. كي يطلب منك **`GEMINI_API_KEY`**:
   - حطّ المفتاح متاعك المجاني من [Google AI Studio](https://aistudio.google.com/apikey) (ما تحطّوش في الكود!).
5. اضغط **Apply / Deploy** واستنّى دقيقة — يجيك رابط حيّ كيما `https://bouhmid-ai.onrender.com`!
6. *(اختياري كان تحب دخول Google يخدم عالرابط الجديد متاع Render)*:
   - زيد الدومين `bouhmid-ai.onrender.com` في **Firebase Console → Authentication → Settings → Authorized domains**.
   - *(ملاحظة: شات الضيف والـ Gemini AI يخدمو طول من غير الخطوة هاذي!)*

## تجربة محلية (على جهازك)

```bash
GEMINI_API_KEY="مفتاحك" npm start
# وبعد افتح http://localhost:8080
```
