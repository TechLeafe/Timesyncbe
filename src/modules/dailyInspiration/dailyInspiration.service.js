const crypto = require("crypto");
const DailyInspiration = require("./dailyInspiration.model");

const ROTATION_START_DATE = "2026-11-16";
const CATEGORIES = ["Motivation", "Technology", "Science"];

const getISTDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());

const getDailyCategory = (date) => {
  const start = new Date(`${ROTATION_START_DATE}T00:00:00Z`);
  const current = new Date(`${date}T00:00:00Z`);
  const days = Math.floor((current - start) / 86400000);

  return CATEGORIES[((days % 3) + 3) % 3];
};

const fetchJson = async (url) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    headers: {
      Accept: "application/json",
      "User-Agent": "TimeSyncHRMS/1.0 (Daily Inspiration)",
    },
  });

  if (!response.ok) {
    throw new Error(`External API returned ${response.status}`);
  }

  return response.json();
};

const normalizeContent = (content) =>
  content
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");

const createContentHash = (content) =>
  crypto.createHash("sha256").update(normalizeContent(content)).digest("hex");

// ---------------- MOTIVATION: ZENQUOTES ----------------

const fetchMotivationCandidates = async () => {
  const candidates = [];

  // Keep within the free API's request limit.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const data = await fetchJson("https://zenquotes.io/api/random");

      const quote = Array.isArray(data) ? data[0] : null;

      if (
        quote &&
        typeof quote.q === "string" &&
        quote.q.trim() &&
        typeof quote.a === "string" &&
        quote.a.trim() &&
        quote.a !== "zenquotes.io"
      ) {
        candidates.push({
          category: "Motivation",
          content: quote.q.trim(),
          author: quote.a.trim(),
          source: "ZenQuotes",
          sourceUrl: "https://zenquotes.io/",
          externalId: null,
          publishedAt: null,
        });
      }
    } catch (error) {
      console.error("ZenQuotes request failed:", error.message);
    }
  }

  return candidates;
};

// ---------------- TECHNOLOGY: WIKIPEDIA ----------------

const extractCompleteSentences = (text) => {
  if (typeof text !== "string") return "";

  const sentences = text.match(/[^.!?]+[.!?]+/g) || [];

  const validSentences = sentences.filter((sentence) => {
    const cleaned = sentence.trim();
    const words = cleaned.split(/\s+/);

    // Reject fragments such as "He is U."
    if (words.length < 6) return false;

    // Reject suspiciously short final statements.
    if (cleaned.length < 35) return false;

    return true;
  });

  return validSentences.slice(0, 2).join(" ").trim();
};

const fetchTechnologyCandidates = async () => {
  const searchUrl = new URL("https://en.wikipedia.org/w/api.php");

  searchUrl.search = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch:
      "technology OR computer science OR computing OR artificial intelligence",
    srnamespace: "0",
    srlimit: "20",
    format: "json",
    origin: "*",
  }).toString();

  const searchData = await fetchJson(searchUrl.toString());
  const results = searchData?.query?.search || [];

  // Shuffle results so the same first article is not always selected.
  const shuffled = results.sort(() => Math.random() - 0.5);
  const candidates = [];

  for (const result of shuffled.slice(0, 10)) {
    try {
      const title = result.title;

      const summaryUrl =
        "https://en.wikipedia.org/api/rest_v1/page/summary/" +
        encodeURIComponent(title);

      const article = await fetchJson(summaryUrl);

      if (!article.extract || article.type === "disambiguation") {
        continue;
      }

      const content = extractCompleteSentences(article.extract);

      if (content.length < 50) continue;

      candidates.push({
        category: "Technology",
        content,
        author: "Wikipedia",
        source: "Wikipedia",
        sourceUrl:
          article.content_urls?.desktop?.page ||
          `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
        externalId: String(article.pageid || title),
        publishedAt: null,
      });
    } catch (error) {
      console.error("Wikipedia article request failed:", error.message);
    }
  }

  return candidates;
};

// ---------------- SCIENCE: NASA APOD ----------------

const fetchScienceCandidates = async () => {
  const url = new URL("https://science.nasa.gov/wp-json/wp/v2/apod-basic");

  url.searchParams.set("count", "10");

  const data = await fetchJson(url.toString());
  const items = Array.isArray(data) ? data : [data];
  const candidates = [];

  for (const item of items) {
    const rendered =
      item.explanation || item.description || item.content?.rendered || "";

    const plainText = rendered
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();

    if (plainText.length < 50) continue;

    const sentences = plainText.match(/[^.!?]+[.!?]+/g) || [];
    const content = sentences.slice(0, 2).join(" ").trim();

    if (content.length < 50) continue;

    const sourceUrl = item.permalink || item.link;

    if (
      !sourceUrl ||
      !/^https:\/\/(science\.nasa\.gov|apod\.nasa\.gov)\//i.test(sourceUrl)
    ) {
      continue;
    }

    candidates.push({
      category: "Science",
      content,
      author: "NASA",
      source: "NASA APOD",
      sourceUrl,
      externalId: String(item.post_id || item.id || item.date || ""),
      publishedAt: item.date ? new Date(item.date) : null,
    });
  }

  return candidates;
};

// ---------------- CONTENT HISTORY ----------------

const isPreviouslyUsed = (candidate, history) => {
  const candidateText = normalizeContent(candidate.content);
  const candidateHash = createContentHash(candidate.content);

  return history.some((item) => {
    if (item.contentHash && item.contentHash === candidateHash) {
      return true;
    }

    return normalizeContent(item.content) === candidateText;
  });
};

const getExternalCandidates = async (category) => {
  switch (category) {
    case "Motivation":
      return fetchMotivationCandidates();

    case "Technology":
      return fetchTechnologyCandidates();

    case "Science":
      return fetchScienceCandidates();

    default:
      throw new Error(`Unsupported inspiration category: ${category}`);
  }
};

// ---------------- MAIN SERVICE ----------------

const getDailyInspiration = async () => {
  const today = getISTDate();

  // Reuse today's record only if it came from an external source.
  const existing = await DailyInspiration.findOne({
    date: today,
  }).lean();

  const category = getDailyCategory(today);

  if (
    existing &&
    existing.source &&
    existing.source !== "Local Inspiration" &&
    existing.category === category
  ) {
    return existing;
  }

  // Load history to prevent previously displayed content.
  const history = await DailyInspiration.find({})
    .select("content contentHash")
    .lean();

  const candidates = await getExternalCandidates(category);

  if (!candidates.length) {
    throw new Error(`No content received from the external ${category} source`);
  }

  for (const candidate of candidates) {
    if (isPreviouslyUsed(candidate, history)) {
      continue;
    }

    const contentHash = createContentHash(candidate.content);

    try {
      const saved = await DailyInspiration.findOneAndUpdate(
        { date: today },
        {
          $set: {
            ...candidate,
            date: today,
            contentHash,
          },
        },
        {
          new: true,
          upsert: true,
          runValidators: true,
        },
      ).lean();

      return saved;
    } catch (error) {
      // Another request may have saved today's record first.
      if (error.code === 11000) {
        const todayRecord = await DailyInspiration.findOne({
          date: today,
        }).lean();

        if (todayRecord && todayRecord.source !== "Local Inspiration") {
          return todayRecord;
        }

        // A duplicate contentHash means try another external candidate.
        continue;
      }

      throw error;
    }
  }

  throw new Error(
    `No new ${category} content was available. All fetched items were previously displayed.`,
  );
};

module.exports = {
  getDailyInspiration,
};
