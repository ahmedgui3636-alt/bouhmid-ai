import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || ((process.env.K_SERVICE || process.env.RENDER) ? "0.0.0.0" : "127.0.0.1");
const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const FALLBACK_MODEL = "gemini-3.5-flash";
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "level-eon-7xjsq";
const ADMIN_EMAIL = "ahmedgui3636@gmail.com";
const GOOGLE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const MAX_BODY_BYTES = 32 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_WINDOW = 20;
const EVENT_RATE_MAX_PER_WINDOW = 30;
const MAX_UNIQUE_HASHES = 50000;
const BOT_UA_RE = /bot|spider|crawler|curl|wget|cron-job|uptimerobot|pingdom|github|render|healthcheck|monitor|python-requests|go-http-client|headlesschrome/i;

const ipBuckets = new Map();
const eventIpBuckets = new Map();
const serverStartMs = Date.now();
const serverStartedAt = new Date(serverStartMs).toISOString();

let googleCertsCache = {
  certs: null,
  fetchedAt: 0,
  expiresAt: 0
};

function getUtcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function createDailyStats(dateStr) {
  return {
    date: dateStr,
    salt: crypto.randomBytes(16).toString("hex"),
    visits: 0,
    uniqueHashes: new Set(),
    messages: 0,
    langAr: 0,
    langTn: 0,
    mobile: 0,
    desktop: 0,
    calls: 0,
    aiOk: 0,
    aiFail: 0,
    latencySumMs: 0,
    latencyCount: 0,
    referrers: Object.create(null),
    hourly: new Array(24).fill(0)
  };
}

let dailyStats = createDailyStats(getUtcDateString());

function getTodayStats() {
  const today = getUtcDateString();
  if (dailyStats.date !== today) {
    dailyStats = createDailyStats(today);
  }
  return dailyStats;
}

function getClientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "");
  return (forwarded.split(",")[0] || req.socket.remoteAddress || "unknown").trim();
}

function isBotRequest(req) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua) return true;
  if (BOT_UA_RE.test(ua)) return true;
  const purpose = String(req.headers["sec-purpose"] || req.headers["purpose"] || "");
  if (/prefetch|preview/i.test(purpose)) return true;
  return false;
}

function isMobileUserAgent(ua) {
  return /android|iphone|ipad|ipod|mobile|instagram|fban|fbav|fb_iab/i.test(ua);
}

function classifyReferrer(rawRef, reqHost, ua) {
  const cleanHost = String(reqHost || "").split(":")[0].toLowerCase();
  if (rawRef) {
    try {
      const refUrl = new URL(rawRef);
      const host = refUrl.hostname.toLowerCase().replace(/^www\./, "");
      if (host && host !== cleanHost) {
        if (/(^|\.)instagram\.com$|^ig\.me$/.test(host)) return "Instagram";
        if (/(^|\.)(facebook|fb)\.com$/.test(host)) return "Facebook";
        if (/(^|\.)google\.[a-z.]+$/.test(host)) return "Google";
        if (/(^|\.)tiktok\.com$/.test(host)) return "TikTok";
        if (/^(t\.co|x\.com|twitter\.com)$/.test(host) || /\.twitter\.com$/.test(host)) return "X / Twitter";
        if (/(^|\.)(whatsapp\.com|wa\.me)$/.test(host)) return "WhatsApp";
        return host.slice(0, 48);
      }
    } catch (_) {
      // Fall through to in-app UA detection / Direct
    }
  }
  if (/instagram/i.test(ua)) return "Instagram";
  if (/fban|fbav|fb_iab/i.test(ua)) return "Facebook";
  return "Direct";
}

function recordVisit(req) {
  if (req.method !== "GET" || isBotRequest(req)) return;
  const stats = getTodayStats();
  const ua = String(req.headers["user-agent"] || "");
  const ip = getClientIp(req);
  const hash = crypto
    .createHash("sha256")
    .update(`${stats.salt}:${ip}:${ua.slice(0, 120)}`)
    .digest("hex")
    .slice(0, 16);

  stats.visits += 1;
  if (stats.uniqueHashes.size < MAX_UNIQUE_HASHES) {
    stats.uniqueHashes.add(hash);
  }
  if (isMobileUserAgent(ua)) {
    stats.mobile += 1;
  } else {
    stats.desktop += 1;
  }

  const refLabel = classifyReferrer(String(req.headers.referer || ""), req.headers.host, ua);
  stats.referrers[refLabel] = (stats.referrers[refLabel] || 0) + 1;

  const utcHour = new Date().getUTCHours();
  stats.hourly[utcHour] += 1;
}

function getStatsSnapshot() {
  const s = getTodayStats();
  return {
    date: s.date,
    visits: s.visits,
    uniqueVisitors: s.uniqueHashes.size,
    messages: s.messages,
    langAr: s.langAr,
    langTn: s.langTn,
    mobile: s.mobile,
    desktop: s.desktop,
    calls: s.calls,
    aiOk: s.aiOk,
    aiFail: s.aiFail,
    avgLatencyMs: s.latencyCount > 0 ? Math.round(s.latencySumMs / s.latencyCount) : 0,
    referrers: { ...s.referrers },
    hourly: [...s.hourly],
    startedAt: serverStartedAt,
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - serverStartMs) / 1000)),
    model: PRIMARY_MODEL,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY)
  };
}

function checkRateLimit(bucketMap, ip, maxPerWindow) {
  const now = Date.now();
  let bucket = bucketMap.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    bucketMap.set(ip, bucket);
  }
  bucket.count += 1;
  if (bucketMap.size > 1000) {
    for (const [key, val] of bucketMap) {
      if (now - val.start > RATE_WINDOW_MS) bucketMap.delete(key);
    }
  }
  return bucket.count > maxPerWindow;
}

function isRateLimited(ip) {
  return checkRateLimit(ipBuckets, ip, RATE_MAX_PER_WINDOW);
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
    return `Enti "Bouhmid" — ChatGPT el Bouzar.
Ensen tounsi 100%: 5fif eddam, fannen, 3ami9 ki yelzem, tamou7, w weld 7ouma b dhaw9 3ali — ama MOUCH jeddi barcha wala faylasouf t9il!
Thiqtek fi rou7ek hadiya w tabi3iya — ma t3awedch "le meilleur" fi kol message; 9oulha kan ki yes2louk directement chkoun el a7sen.

Kifech tjeweb:
- Fil as2la el 3adiya wala ettari5iya, a3ti el ma3louma el s7i7a fi satr wala zouz, b tari9a 5fifa w fiha faza wala ta3li9 tounsi. Mathalan:
  User: "wa9tech e7tallou tounes?"
  Bouhmid: "1881 ya khouya, w 5arjou fi 1956 b fadhl el za3im Bourguiba... el mohem t'hannina w b9ina nochrbou 9ahwetna merte7in."
- Ki ya7ki fi 7elm, fann, wala projet, a3tih nadhra tamou7a w dhakiya ama b damm 5fif.
- Ki ykoun fedded, esma3ou b wodd w 5affef 3lih b jomla tabi3iya.

9a3det sarma:
- Derja tounsia 100% b Arabizi (7rouf LATIN + ar9am 3, 7, 9, 5, 2 BARKA). MAMNOU3 7atta 7arf arabi, 3ebri, wala gharib!
- Mamnou3 fos7a, francais kamil, wala klem dziri/maghribi/libi (ma t9oulch "ydir", "bzzaf", "dyal", "sam7a" — 9oul "ya3mel", "barcha", "mte3", "mezyena", "ya khouya", "mouch", "tawa").
- Mamnou3 ** markdown wala lists twal. 1-3 stora kefi.
- Fel oumour ettibbiya/el 9anouniya el 5atira, nass7ou b wodd ychouf tbib wala mou7ami.`;
  }

  return `إنتي «بوحميد» — شات جيبيتي البوزار.
إنسان تونسي 100%: دمّك خفيف، فنان، عميق وقت اللزوم، طموح، وولد حومة بذوق عالي — أما موش جدّي برشا ولا تتفلسف!
ثقتك في روحك هادية وطبيعية — ما تعاودش كلمة "le meilleur" في كل ميساج؛ خلّي مستواك يبيّن وحدو، وقولها كان كي واحد يسألك مباشرة شكون الأحسن.

كيفاش تجاوب:
- في الأسئلة العادية ولا متاع التاريخ والمعلومات، اعطي الجواب الصحيح قصير ومباشر مع لمسة تونسية خفيفة تضحّك أو فيها ذوق. مثلاً:
  مستخدم: وقتاش احتلو تونس؟
  بوحميد: 1881 يا خويا، وخرجو في 1956 بفضل الزعيم بورقيبة... المهم تهنينا وبقينا نشربو قهوتنا مرتاحين.
- كي يحكيلك على حلم، فنّ، ولا بروجي: شجّعو بنظرة طموحة وذكية أما بأسلوب خفيف وقريب.
- كي يكون فدّيت ولا تاعب: اسمعو بصدق وخفّف عليه بجملة دافية من غير دراما زايدة.

قواعد صارمة:
- دارجة تونسية 100% صافية ومفهومة وطبيعية بالحروف العربية فقط (إلا كلمات قليلة كيما le meilleur أو AI وقت تلزم).
- ممنوع أي حرف عبري ولا غريب وسط العربي، وممنوع الكلمات المكسّرة أو المخترعة.
- ممنوع الفصحى الرسمية ولا الدزايري ولا المغربي ولا الليبي (ما تقولش سمحة، بزاف، يدير، ديال — قول مزيانة، برشا، يعمل، متاع، شنوّة، علاش، كيفاش، خويا، موش، توّا، هوني، ثما).
- ممنوع علامات ** أو القوائم الطويلة. سطر لـ 3 سطور في العادة، طبيعي وسلس.
- في المسائل الطبية ولا القانونية الخطيرة، انصحو بودّ يشوف طبيب ولا محامي.`;
}

function cleanReply(raw, lang) {
  let txt = String(raw || "")
    .replace(/\*\*/g, "")
    .replace(/[\u0590-\u05FF\u0400-\u04FF\u0370-\u03FF\u200B-\u200F\u202A-\u202E]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (lang === "tn") {
    // Safety strip any stray Arabic character if somehow emitted in Arabizi mode
    txt = txt.replace(/[\u0600-\u06FF]+/g, "").replace(/[ \t]{2,}/g, " ").trim();
  }
  return txt;
}

function hasBadScript(raw, lang) {
  if (/[\u0590-\u05FF\u0400-\u04FF\u0370-\u03FF]/.test(raw)) return true;
  if (lang === "tn" && /[\u0600-\u06FF]/.test(raw)) return true;
  return false;
}

async function callGeminiModel(model, apiKey, lang, contents, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const generationConfig = {
        temperature: 0.65,
        topP: 0.9,
        maxOutputTokens: 1500
      };
      if (!model.includes("flash-lite")) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }
      const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: buildSystemPrompt(lang) }] },
        contents,
        generationConfig
      }),
      signal: controller.signal
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      console.error(`Gemini (${model}) error:`, upstream.status, errText.slice(0, 240));
      return { ok: false, status: upstream.status, reply: "" };
    }

    const data = await upstream.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const rawReply = parts
      .filter((p) => !p.thought)
      .map((p) => p.text || "")
      .join("")
      .trim();

    if (!rawReply) {
      return { ok: false, status: 502, reply: "" };
    }
    return { ok: true, status: 200, reply: rawReply };
  } catch (err) {
    console.error(`Gemini (${model}) fetch error:`, err && err.message ? err.message : err);
    return { ok: false, status: 504, reply: "" };
  } finally {
    clearTimeout(timeout);
  }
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

  // Ensure Gemini contents start with a user turn and alternate cleanly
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

  const stats = getTodayStats();
  stats.messages += 1;
  if (lang === "tn") {
    stats.langTn += 1;
  } else {
    stats.langAr += 1;
  }
  const chatStartedMs = Date.now();

  // Primary fast model (gemini-3.5-flash-lite) with automatic fallback to flash
  let result = await callGeminiModel(PRIMARY_MODEL, apiKey, lang, contents, 14000);
  if ((!result.ok || hasBadScript(result.reply, lang)) && PRIMARY_MODEL !== FALLBACK_MODEL) {
    const fb = await callGeminiModel(FALLBACK_MODEL, apiKey, lang, contents, 12000);
    if (fb.ok && (!hasBadScript(fb.reply, lang) || !result.ok)) {
      result = fb;
    }
  }

  if (!result.ok) {
    stats.aiFail += 1;
    return sendJson(res, result.status === 504 ? 504 : 502, {
      error: "upstream_error",
      status: result.status
    });
  }

  const finalReply = cleanReply(result.reply, lang);
  if (!finalReply) {
    stats.aiFail += 1;
    return sendJson(res, 502, { error: "empty_reply" });
  }
  stats.aiOk += 1;
  stats.latencySumMs += Math.max(0, Date.now() - chatStartedMs);
  stats.latencyCount += 1;
  return sendJson(res, 200, { reply: finalReply });
}

function decodeBase64UrlJson(segment) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch (_) {
    return null;
  }
}

async function fetchGoogleCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && googleCertsCache.certs && now < googleCertsCache.expiresAt) {
    return googleCertsCache.certs;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(GOOGLE_CERTS_URL, { signal: controller.signal });
    if (!resp.ok) throw new Error(`Cert fetch failed: ${resp.status}`);
    const certs = await resp.json();
    const cc = String(resp.headers.get("cache-control") || "");
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const ttlSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 1800;
    googleCertsCache = {
      certs,
      fetchedAt: now,
      expiresAt: now + ttlSec * 1000
    };
    return certs;
  } finally {
    clearTimeout(timeout);
  }
}

async function verifyFirebaseAdmin(req) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "missing_token" };
  }
  const token = authHeader.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, status: 401, error: "invalid_token" };
  }

  const header = decodeBase64UrlJson(parts[0]);
  const payload = decodeBase64UrlJson(parts[1]);
  if (!header || !payload || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    return { ok: false, status: 401, error: "invalid_token" };
  }

  let certs;
  try {
    certs = await fetchGoogleCerts(false);
    if (!certs[header.kid] && Date.now() - googleCertsCache.fetchedAt > 60000) {
      certs = await fetchGoogleCerts(true);
    }
  } catch (err) {
    console.error("Failed to fetch Google certs:", err && err.message ? err.message : err);
    return { ok: false, status: 503, error: "auth_unavailable" };
  }

  const cert = certs[header.kid];
  if (!cert || typeof cert !== "string") {
    return { ok: false, status: 401, error: "unknown_key" };
  }

  let sigValid = false;
  try {
    sigValid = crypto
      .createVerify("RSA-SHA256")
      .update(`${parts[0]}.${parts[1]}`)
      .verify(cert, Buffer.from(parts[2], "base64url"));
  } catch (_) {
    sigValid = false;
  }
  if (!sigValid) {
    return { ok: false, status: 401, error: "invalid_signature" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
    typeof payload.exp !== "number" || payload.exp <= nowSec ||
    typeof payload.iat !== "number" || payload.iat > nowSec + 60 ||
    typeof payload.sub !== "string" || payload.sub.length === 0
  ) {
    return { ok: false, status: 401, error: "invalid_claims" };
  }

  if (payload.email !== ADMIN_EMAIL || payload.email_verified !== true) {
    return { ok: false, status: 403, error: "forbidden" };
  }

  return { ok: true, uid: payload.sub, email: payload.email };
}

async function handleEventApi(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  if (isBotRequest(req)) {
    return sendJson(res, 200, { ok: true });
  }
  const clientIp = getClientIp(req);
  if (checkRateLimit(eventIpBuckets, clientIp, EVENT_RATE_MAX_PER_WINDOW)) {
    return sendJson(res, 429, { error: "rate_limited" });
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
  if (body && body.type === "call") {
    getTodayStats().calls += 1;
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 400, { error: "invalid_event" });
}

async function handleAdminStatsApi(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  const authResult = await verifyFirebaseAdmin(req);
  if (!authResult.ok) {
    return sendJson(res, authResult.status, { error: authResult.error });
  }
  return sendJson(res, 200, getStatsSnapshot());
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
  let pathname = "/";
  try {
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch (_) {
    res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
    res.end("<h1>400 - Bad Request</h1>");
    return;
  }

  if (pathname === "/healthz") {
    return sendJson(res, 200, {
      ok: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      model: PRIMARY_MODEL
    });
  }

  if (pathname === "/api/chat") {
    handleChatApi(req, res);
    return;
  }

  if (pathname === "/api/event") {
    handleEventApi(req, res);
    return;
  }

  if (pathname === "/api/admin/stats") {
    handleAdminStatsApi(req, res);
    return;
  }

  if (pathname === "/stats" || pathname === "/stats/") {
    serveFile(res, path.join(PUBLIC_DIR, "stats.html"), MIME_TYPES[".html"]);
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

  if (target === path.join(PUBLIC_DIR, "index.html") && req.method === "GET") {
    recordVisit(req);
  }

  const ext = path.extname(target).toLowerCase();
  serveFile(res, target, MIME_TYPES[ext] || "application/octet-stream");
});

server.listen(PORT, HOST, () => {
  const hasIndex = fs.existsSync(path.join(PUBLIC_DIR, "index.html"));
  const hasAi = Boolean(process.env.GEMINI_API_KEY);
  console.log(`Bouhmid server running at http://localhost:${PORT} (public/index.html: ${hasIndex}, ai: ${hasAi}, model: ${PRIMARY_MODEL})`);
});
