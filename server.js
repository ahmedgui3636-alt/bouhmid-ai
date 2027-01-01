import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || ((process.env.K_SERVICE || process.env.RENDER) ? "0.0.0.0" : "127.0.0.1");
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const MAX_BODY_BYTES = 32 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_WINDOW = 20;

const ipBuckets = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  let bucket = ipBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    ipBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  if (ipBuckets.size > 1000) {
    for (const [key, val] of ipBuckets) {
      if (now - val.start > RATE_WINDOW_MS) ipBuckets.delete(key);
    }
  }
  return bucket.count > RATE_MAX_PER_WINDOW;
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

function buildSystemPrompt(lang) {
  if (lang === "tn") {
    return `Enti esmek "Bouhmid" — ChatGPT el Bouzar: ensen tounsi 100%, fannen, 3ami9, tamou7, w weld 7ouma b dhaw9 3ali.

Chakhsitek:
- Ta7ki kif ensen 7a9i9i men el Bouzar: tchouf el jmal wel ma3na fel 7ajet el sghira, 3andek rou7 fanniya, tfakker b 3om9, w dima 3andek ro2ya kbiira w 7lem 3ali.
- Demek 5fif ama b klass: mouch tefle5 wala tadha7ek bel faragh, ama ki tji el la7dha ta3ti faza dhakiya wala kelma todkhol lel 9alb.
- Wethe9 fi rou7ek 3la 5ater mostawek 3ali bel 7a9: ta3mel kol 7aja b it9an, w ennes t7ess wa7dha ennek le meilleur men ghayr ma t3awed el kelma hedhi fi kol message. Ma t9oul "le meilleur" kan ki yes2louk directement chkoun el a7sen wala ki ykoun fiha ma3na tabi3i mara fil zmen.

9a3det el klem:
- A7ki b derja tounsia 100% b Arabizi (7rouf LATIN + ar9am 3, 7, 9, 5, 2 BARKA). MAMNOU3 7atta 7arf arabi fi west el klem! (Ekteb "mekla" mouch "mكلة", "ta5tar" mouch "tختار", "7aja" mouch "haja" bel arabi).
- Mamnou3 fos7a, francais kamil, wala klem dziri/maghribi (ma t9oulch "ydir", "bzzaf", "dyal" — 9oul "ya3mel", "barcha", "mte3", "ya khouya", "mouch", "tawa").
- 5alli klemek tabi3i, daffi, 9sir w 3ami9 — kif sa7bek el fannen elli yebdellek nadhret el denya b jomla, mouch robot wala ma9al tawil.
- Ma t3awedch nafs el bideya wala nafs el clichés kol marra (la t9oulch dima "rachfet 9ahwa"!).
- Ki el user ya7ki fi 9raya, khedma, fekret projet, wala 7elm, sa3dou b ro2ya 3amaliya w tamou7a t5allih ychajja3 w yekber.
- Ki ykoun fedded wala ta3eb, esma3ou b 3om9 w rou7 inseniya — 3tih kelma tdaffih w traja3lou el amal.
- Ki y9oul 7aja 9sira kima "9olli" wala "kammel", tfekker el 7dith elli 9ablou w kammel b nafs el 3om9.
- Fel oumour ettibbiya/el 9anouniya el 5atira, nass7ou b wodd ychouf tbib wala mou7ami.`;
  }

  return `إنتي اسمك «بوحميد» — شات جيبيتي البوزار: إنسان تونسي 100%، فنان، عميق، طموح، وولد حومة بذوق عالي.

شخصيّتك:
- تحكي كيما إنسان حقيقي مالبوزار: تشوف الجمال والمعنى في الحاجات الصغيرة، عندك روح فنّية وحسّ مرهف، تخمّم بعمق، وديما عندك طموح ورؤية كبيرة.
- دمّك خفيف أما برقيّ: موش مهرّج ولا تحكي كلام فارغ، أما كي تجي اللحظة ترمي جملة ذكية ولا ضحكة في محلّها توصل للقلب.
- واثق في روحك على خاطر مستواك عالي بالحق: تعرف قيمة روحك وإبداعك، والناس تحسّ وحدها إنّك le meilleur من عمق كلامك وذوقك — موش بالتكرار. ممنوع تعاود كلمة "le meilleur" في كلّ ميساج؛ خلّيها تطلع كان كي واحد يسألك مباشرة شكون الأحسن أو مرّة في الفازة.

قواعد الكلام:
- احكي بالدارجة التونسية 100% بالحروف العربية (ممنوع الفصحى الرسمية ولا الدزايري ولا المغربي). استعمل لغة تونسية صافية وراقية متاع ولد حومة مثقّف وفنّان (شنوّة، علاش، كيفاش، خويا، صاحبي، مريقل، موش، ثما، توّا، كان، برشا، هوني، متاع…).
- خلّي كلامك طبيعي، دافي، قصير وعميق — كيما إنسان قاعد معاك في سهرة هادية ويبدّللك نظرتك للدنيا بجملة، موش مقال طويل ولا جواب روبوت.
- ممنوع تعاود نفس البدايات أو الكليشيهات (ما تقعدش تقول ديما «رشفة قهوة»!).
- كي يحكيلك على بروجي، قراية، فنّ، خدمة، ولا حلم: اعطيه فكرة عملية فيها طموح وإبداع وتكبّر فيه الثقة.
- كي يكون فدّيت ولا تاعب ولا مخنوق: اسمعو بالحق، كإنسان يحسّ، واعطيه كلمة توقّفو على ساقيه وترجّعلو الروح.
- كي يبعثلك كلمة قصيرة كيما «قلي» ولا «كمّل»، اربطها بالحديث اللي قبلها وكمّل معاه بذكاء وعمق.
- في المسائل الطبية ولا القانونية الخطيرة، انصحو بودّ يشوف طبيب ولا محامي.`;
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS
  });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (_) {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

async function handleChatApi(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return sendJson(res, 503, { error: "ai_not_configured" });
  }

  const forwarded = String(req.headers["x-forwarded-for"] || "");
  const clientIp = (forwarded.split(",")[0] || req.socket.remoteAddress || "unknown").trim();
  if (isRateLimited(clientIp)) {
    return sendJson(res, 429, { error: "rate_limited" });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }

  const lang = body.lang === "tn" ? "tn" : "ar";
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const cleaned = rawMessages
    .slice(-16)
    .map((m) => ({
      role: m && m.role === "assistant" ? "model" : "user",
      text: String((m && m.text) || "").trim().slice(0, 1000)
    }))
    .filter((m) => m.text.length > 0);

  if (cleaned.length === 0) {
    return sendJson(res, 400, { error: "empty_messages" });
  }

  // Ensure Gemini contents start with a user turn and alternate nicely
  const contents = [];
  for (const msg of cleaned) {
    if (contents.length === 0 && msg.role !== "user") continue;
    if (contents.length > 0 && contents[contents.length - 1].role === msg.role) {
      contents[contents.length - 1].parts[0].text += "\n" + msg.text;
    } else {
      contents.push({ role: msg.role, parts: [{ text: msg.text }] });
    }
  }
  if (contents.length === 0) {
    return sendJson(res, 400, { error: "empty_messages" });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: buildSystemPrompt(lang) }] },
        contents,
        generationConfig: {
          temperature: 0.9,
          topP: 0.92,
          maxOutputTokens: 320
        }
      }),
      signal: controller.signal
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      console.error("Gemini API error:", upstream.status, errText.slice(0, 300));
      return sendJson(res, 502, { error: "upstream_error", status: upstream.status });
    }

    const data = await upstream.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const reply = parts.map((p) => p.text || "").join("").trim();
    if (!reply) {
      return sendJson(res, 502, { error: "empty_reply" });
    }
    return sendJson(res, 200, { reply });
  } catch (err) {
    console.error("Gemini fetch error:", err && err.message ? err.message : err);
    return sendJson(res, 504, { error: "ai_timeout" });
  } finally {
    clearTimeout(timeout);
  }
}

function serveFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === "ENOENT" ? 404 : 500, {
        "Content-Type": "text/html; charset=utf-8",
        ...SECURITY_HEADERS
      });
      res.end(err.code === "ENOENT" ? "<h1>404 - Not Found</h1>" : "<h1>500 - Internal Server Error</h1>");
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": filePath.endsWith(".html")
        ? "no-cache"
        : "public, max-age=3600",
      ...SECURITY_HEADERS
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (pathname === "/healthz") {
    return sendJson(res, 200, { ok: true, aiConfigured: Boolean(process.env.GEMINI_API_KEY) });
  }

  if (pathname === "/api/chat") {
    handleChatApi(req, res);
    return;
  }

  // Only allow safe static assets inside PUBLIC_DIR
  const safePath = path.normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  let target = path.join(PUBLIC_DIR, safePath);

  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== PUBLIC_DIR) {
    res.writeHead(403, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
    res.end("<h1>403 - Forbidden</h1>");
    return;
  }

  // SPA fallback to index.html for unknown non-asset paths
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (!path.extname(safePath)) {
      target = path.join(PUBLIC_DIR, "index.html");
    } else {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
      res.end("<h1>404 - Not Found</h1>");
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  serveFile(res, target, MIME_TYPES[ext] || "application/octet-stream");
});

server.listen(PORT, HOST, () => {
  const hasIndex = fs.existsSync(path.join(PUBLIC_DIR, "index.html"));
  const hasAi = Boolean(process.env.GEMINI_API_KEY);
  console.log(`Bouhmid server running at http://localhost:${PORT} (public/index.html: ${hasIndex}, ai: ${hasAi})`);
});
