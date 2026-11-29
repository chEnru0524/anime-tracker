import { z } from "zod";
import { readCache, writeCache } from "./db";
import { title, type Anime, type Platform } from "./model";

const source =
  "https://raw.githubusercontent.com/bangumi-data/bangumi-data/master/dist/data.json";
const site = z.object({
  site: z.string(),
  id: z.string().default(""),
  url: z.string().optional(),
  regions: z.array(z.string()).optional(),
});
export const platformDatasetSchema = z.object({
  siteMeta: z.record(
    z.string(),
    z.object({
      title: z.string(),
      type: z.string(),
      urlTemplate: z.string(),
      regions: z.array(z.string()).optional(),
    }),
  ),
  items: z.array(
    z.object({
      title: z.string(),
      titleTranslate: z.record(z.string(), z.array(z.string())).optional(),
      begin: z.string(),
      sites: z.array(site),
    }),
  ),
});
const schema = platformDatasetSchema;
type Data = z.infer<typeof schema>;
type Item = Data["items"][number];

type DatasetIndex = {
  byMal: Map<string, Item[]>;
  byBangumi: Map<string, Item[]>;
  byTitle: Map<string, Item[]>;
};

let pending: Promise<{ data: Data; stale: boolean }> | undefined;
let memoryDataset: { at: number; data: Data; stale: boolean } | undefined;
const indexCache = new WeakMap<Data, DatasetIndex>();

function normTitle(s: string) {
  return s
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function getIndex(data: Data): DatasetIndex {
  const existing = indexCache.get(data);
  if (existing) return existing;
  const byMal = new Map<string, Item[]>();
  const byBangumi = new Map<string, Item[]>();
  const byTitle = new Map<string, Item[]>();
  const push = (map: Map<string, Item[]>, key: string, item: Item) => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };
  for (const item of data.items) {
    for (const s of item.sites) {
      if (s.site === "mal" && s.id) push(byMal, s.id, item);
      else if (s.site === "bangumi" && s.id) push(byBangumi, s.id, item);
    }
    push(byTitle, normTitle(item.title), item);
    for (const lang of ["zh-Hant", "zh-Hans"]) {
      for (const t of item.titleTranslate?.[lang] ?? []) {
        push(byTitle, normTitle(t), item);
      }
    }
  }
  const idx = { byMal, byBangumi, byTitle };
  indexCache.set(data, idx);
  return idx;
}

async function dataset() {
  if (memoryDataset && Date.now() - memoryDataset.at < 86400000) {
    return { data: memoryDataset.data, stale: memoryDataset.stale };
  }
  const cached = await readCache(source);
  const parsed = schema.safeParse(cached?.data);
  if (parsed.success && cached && Date.now() - cached.at < 86400000) {
    memoryDataset = { at: cached.at, data: parsed.data, stale: false };
    return { data: parsed.data, stale: false };
  }
  try {
    const response = await fetch(source, {
      credentials: "omit",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("平台資料無法取得");
    const data = schema.parse(await response.json());
    await writeCache(source, data);
    memoryDataset = { at: Date.now(), data, stale: false };
    return { data, stale: false };
  } catch (error) {
    if (parsed.success) {
      memoryDataset = { at: cached?.at ?? Date.now(), data: parsed.data, stale: true };
      return { data: parsed.data, stale: true };
    }
    throw error;
  }
}

function loadDataset() {
  pending ??= dataset().finally(() => {
    pending = undefined;
  });
  return pending;
}

export function matchTaiwanPlatforms(anime: Anime, data: Data): Platform[] {
  const idx = getIndex(data);
  // 1. Match by source ID (MAL or Bangumi).
  let matches: Item[] = [];
  if (!anime.bahamutSeriesId) {
    if (anime.id >= 1e9 && anime.id < 1_500_000_000) {
      matches = idx.byBangumi.get(String(anime.id - 1e9)) ?? [];
    } else if (anime.id < 1e9) {
      matches = idx.byMal.get(String(anime.id)) ?? [];
    }
  }

  // 2. Fallback: exact normalized Japanese title + premiere year.
  if (!matches.length && anime.ja && anime.year !== null) {
    const candidates = idx.byTitle.get(normTitle(anime.ja)) ?? [];
    matches = candidates.filter(
      (item) => new Date(item.begin).getUTCFullYear() === anime.year,
    );
  }

  // 3. Fallback for Bahamut / Chinese-titled records: match zh/title against titleTranslate.
  if (!matches.length) {
    const zhCandidates = [anime.zh, anime.title].filter(Boolean);
    for (const raw of zhCandidates) {
      const candidates = idx.byTitle.get(normTitle(raw)) ?? [];
      if (!candidates.length) continue;
      const narrowed =
        anime.year !== null
          ? candidates.filter(
              (item) => new Date(item.begin).getUTCFullYear() === anime.year,
            )
          : candidates;
      if (narrowed.length === 1) {
        matches = narrowed;
        break;
      }
    }
  }

  if (matches.length !== 1) return [];
  return matches[0].sites.flatMap((s) => {
    const meta = data.siteMeta[s.site];
    if (
      !meta ||
      (!s.id && !s.url) ||
      meta.type !== "onair" ||
      !(s.regions ?? meta.regions ?? []).includes("TW")
    )
      return [];
    const url =
      s.url || meta.urlTemplate.replace("{{id}}", encodeURIComponent(s.id));
    try {
      if (new URL(url).protocol !== "https:") return [];
    } catch {
      return [];
    }
    return [
      {
        name: s.site === "gamer" ? "巴哈姆特動畫瘋" : meta.title,
        url,
        region: "台灣",
        source: "api" as const,
      },
    ];
  });
}

function mergePlatforms(extra: Platform[], base: Platform[]): Platform[] {
  return [
    ...extra,
    ...base.filter(
      (p) => !extra.some((e) => e.url === p.url || e.name === p.name),
    ),
  ];
}

export async function withTaiwanPlatforms(anime: Anime) {
  try {
    const { data, stale } = await loadDataset();
    const extra = matchTaiwanPlatforms(anime, data);
    return {
      anime: { ...anime, platforms: mergePlatforms(extra, anime.platforms) },
      warning: stale ? "平台來源暫時無法連線，目前顯示快取資料。" : undefined,
    };
  } catch {
    return {
      anime,
      warning: "台灣平台補充資料暫時無法取得；既有平台與手動設定仍保留。",
    };
  }
}

export async function withTaiwanPlatformsBatch(items: Anime[]) {
  if (!items.length) return items;
  if (!memoryDataset) {
    // Trigger background download/cache warm-up without blocking seasonal rendering.
    void loadDataset().catch(() => {});
    return items;
  }
  const data = memoryDataset.data;
  return items.map((anime) => {
    const extra = matchTaiwanPlatforms(anime, data);
    if (!extra.length) return anime;
    return { ...anime, platforms: mergePlatforms(extra, anime.platforms) };
  });
}

export function taiwanPlatformSearchLinks(anime: Anime): Array<{
  name: string;
  url: string;
}> {
  const q = encodeURIComponent(title(anime));
  return [
    {
      name: "巴哈姆特動畫瘋",
      url: `https://ani.gamer.com.tw/search.php?keyword=${q}`,
    },
    { name: "Netflix", url: `https://www.netflix.com/search?q=${q}` },
    {
      name: "Disney+",
      url: `https://www.disneyplus.com/zh-hant/search?q=${q}`,
    },
    {
      name: "friDay 影音",
      url: `https://video.friday.tw/search?keyword=${q}`,
    },
    { name: "MyVideo", url: `https://www.myvideo.net.tw/search/${q}` },
    { name: "LINE TV", url: `https://www.linetv.tw/search?q=${q}` },
    {
      name: "Hami Video",
      url: `https://hamivideo.hinet.net/search.do?keyword=${q}`,
    },
    {
      name: "Muse 木棉花 YT",
      url: `https://www.youtube.com/@MuseTW/search?query=${q}`,
    },
    {
      name: "Ani-One YT",
      url: `https://www.youtube.com/@AniOneAnime/search?query=${q}`,
    },
  ];
}
