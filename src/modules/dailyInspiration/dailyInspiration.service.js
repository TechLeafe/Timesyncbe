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
  String(content || "")
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");

const createContentHash = (content) =>
  crypto.createHash("sha256").update(normalizeContent(content)).digest("hex");

// ---------------- CONTENT VALIDATION ----------------

const cleanContent = (content) =>
  String(content || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();

const isSuitableContent = (content) => {
  const text = cleanContent(content);

  if (!text || text.length < 35 || text.length > 180) {
    return false;
  }

  const words = text.split(/\s+/);

  if (words.length < 6 || words.length > 25) {
    return false;
  }

  // Reject incomplete sentences and ellipses.
  if (!/[.!?]$/.test(text) || /\.{2,}$/.test(text)) {
    return false;
  }

  // Keep the content short and easy to scan.
  const longWords = words.filter(
    (word) => word.replace(/[^a-zA-Z]/g, "").length > 14,
  );

  if (longWords.length > 2) {
    return false;
  }

  // Avoid multi-paragraph or excessively long content.
  const sentenceCount = (text.match(/[.!?]+(?=\s|$)/g) || []).length;

  if (sentenceCount > 2) {
    return false;
  }

  return true;
};

const shuffle = (items) => {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
};

// ---------------- MOTIVATION: ZENQUOTES ----------------

const fetchMotivationCandidates = async () => {
  try {
    // One request per generation to respect the free API limit.
    const data = await fetchJson("https://zenquotes.io/api/random");
    const quote = Array.isArray(data) ? data[0] : null;

    if (
      !quote ||
      typeof quote.q !== "string" ||
      typeof quote.a !== "string" ||
      !quote.q.trim() ||
      !quote.a.trim() ||
      quote.a.trim().toLowerCase() === "zenquotes.io"
    ) {
      return [];
    }

    const content = cleanContent(quote.q);

    if (!isSuitableContent(content)) {
      return [];
    }

    return [
      {
        category: "Motivation",
        content,
        author: quote.a.trim(),
        source: "ZenQuotes",
        sourceUrl: "https://zenquotes.io/",
        sourceLicense: null,
        externalId: null,
        publishedAt: null,
        contentOrigin: "external",
      },
    ];
  } catch (error) {
    console.error("ZenQuotes request failed:", error.message);
    return [];
  }
};

// ---------------- TECHNOLOGY: DRIVEBIRD ----------------

const fetchTechnologyCandidates = async () => {
  try {
    const data = await fetchJson(
      "https://www.drivebird.com/api/tech-facts/random?count=10",
    );

    const items = Array.isArray(data?.data) ? data.data : [];

    return shuffle(items)
      .filter((item) => item && isSuitableContent(item.fact))
      .map((item) => ({
        category: "Technology",
        content: cleanContent(item.fact),
        author: null,
        source: "DriveBird Tech Facts",
        sourceUrl: `https://www.drivebird.com/`,
        sourceLicense: null,
        externalId: String(item.id || ""),
        publishedAt: null,
        contentOrigin: "external",
      }));
  } catch (error) {
    console.error("DriveBird Technology request failed:", error.message);
    return [];
  }
};

// ---------------- SCIENCE: DRIVEBIRD ----------------

const isScienceRelated = (item, requestedTopic) => {
  const text = `${item.title || ""} ${item.fact || ""}`.toLowerCase();

  // Avoid generic trivia that happens to be tagged as science.
  if (/\b(chess|leap year|century|months in|tower of hanoi)\b/i.test(text)) {
    return false;
  }

  if (requestedTopic === "space") {
    return /\b(space|planet|venus|mars|earth|moon|star|stars|universe|galaxy|constellation|orbit|astronaut|neutron star|light year|solar system|ocean|mariana trench)\b/i.test(
      text,
    );
  }

  return /\b(science|scientific|atomic|atom|element|platinum|americium|x-rays?|radiation|hormone|oxytocin|chemical|molecule|physics|gravity|electromagnetic|force|proton|neutron|electron|biology|cell|dna|brain|human body)\b/i.test(
    text,
  );
};

const fetchScienceTopic = async (topic) => {
  try {
    const data = await fetchJson(
      `https://www.drivebird.com/api/random-facts/random?count=10&topic=${topic}`,
    );

    const items = Array.isArray(data?.data) ? data.data : [];

    return items
      .filter(
        (item) =>
          item &&
          typeof item.fact === "string" &&
          isScienceRelated(item, topic) &&
          isSuitableContent(item.fact),
      )
      .map((item) => {
        const originalSource = item.source;
        const sourceName =
          typeof originalSource === "object"
            ? originalSource?.name
            : originalSource;

        const licence =
          typeof originalSource === "object" ? originalSource?.licence : null;

        return {
          category: "Science",
          content: cleanContent(item.fact),
          author: null,
          source: sourceName || "DriveBird Random Facts",
          sourceUrl: item.page_url || "https://www.drivebird.com/random-facts",
          sourceLicense: licence || null,
          externalId: String(item.id || ""),
          publishedAt: null,
          contentOrigin: "external",
        };
      });
  } catch (error) {
    console.error(`DriveBird ${topic} request failed:`, error.message);
    return [];
  }
};

const fetchScienceCandidates = async () => {
  const [spaceCandidates, scienceCandidates] = await Promise.all([
    fetchScienceTopic("space"),
    fetchScienceTopic("science"),
  ]);

  return shuffle([...spaceCandidates, ...scienceCandidates]);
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
      return [];
  }
};

// ---------------- STORED FALLBACK ----------------

const isValidStoredFallback = (item) => {
  if (!item || !CATEGORIES.includes(item.category)) {
    return false;
  }

  if (!item.source || !item.content) {
    return false;
  }

  // Never reuse old Wikipedia or hardcoded local content.
  if (
    /wikipedia|local inspiration/i.test(item.source) ||
    /wikipedia/i.test(item.author || "")
  ) {
    return false;
  }

  return isSuitableContent(item.content);
};

const getStoredFallback = (history, scheduledCategory) => {
  const validItems = history.filter(isValidStoredFallback);

  if (!validItems.length) {
    return null;
  }

  // Prefer the scheduled category, then allow another category.
  const sameCategory = validItems.filter(
    (item) => item.category === scheduledCategory,
  );

  const pool = sameCategory.length ? sameCategory : validItems;

  // Prefer recently saved content.
  return pool[0];
};

// ---------------- MAIN SERVICE ----------------

const getDailyInspiration = async () => {
  const today = getISTDate();
  const scheduledCategory = getDailyCategory(today);

  // Reuse today's valid record for all employees.
  const existing = await DailyInspiration.findOne({
    date: today,
  }).lean();

  if (
    existing &&
    existing.source &&
    !/wikipedia|local inspiration/i.test(existing.source) &&
    isSuitableContent(existing.content) &&
    CATEGORIES.includes(existing.category)
  ) {
    return existing;
  }

  // Exclude today's record from history while regenerating it.
  const history = await DailyInspiration.find({
    date: { $ne: today },
  })
    .select(
      "date category content author source sourceUrl sourceLicense contentHash externalId publishedAt createdAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  // Try the scheduled category first, then the other external sources.
  const categoryOrder = [
    scheduledCategory,
    ...CATEGORIES.filter((category) => category !== scheduledCategory),
  ];

  for (const category of categoryOrder) {
    const candidates = await getExternalCandidates(category);

    for (const candidate of shuffle(candidates)) {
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
        if (error.code === 11000) {
          const todayRecord = await DailyInspiration.findOne({
            date: today,
          }).lean();

          if (
            todayRecord &&
            isSuitableContent(todayRecord.content) &&
            !/wikipedia|local inspiration/i.test(todayRecord.source || "")
          ) {
            return todayRecord;
          }

          // A duplicate content hash: try the next candidate.
          continue;
        }

        throw error;
      }
    }
  }

  // External sources failed or only returned repeated/unsuitable content.
  const fallback = getStoredFallback(history, scheduledCategory);

  if (fallback) {
    const fallbackData = {
      category: fallback.category,
      content: fallback.content,
      author: fallback.author || null,
      source: fallback.source,
      sourceUrl: fallback.sourceUrl || null,
      sourceLicense: fallback.sourceLicense || null,
      externalId: fallback.externalId || null,
      publishedAt: fallback.publishedAt || null,
      contentOrigin: "stored-fallback",
      // Do not reuse a globally unique hash for stored fallback.
      contentHash: null,
      date: today,
    };

    return DailyInspiration.findOneAndUpdate(
      { date: today },
      { $set: fallbackData },
      {
        new: true,
        upsert: true,
        runValidators: true,
      },
    ).lean();
  }

  throw new Error(
    "No suitable daily inspiration is available from external or stored sources.",
  );
};

module.exports = {
  getDailyInspiration,
};
