import { readCache, writeCache } from "./db";
import { type Anime, type Platform, type Season } from "./model";
import { type CatalogFilters } from "./catalog";

const ANILIST_URL = "https://graphql.anilist.co";
const ANILIST_OFFSET = 1_500_000_000;
const CACHE_TTL = 30 * 60 * 1000;

let rateLimitedUntil = 0;

export type AniListEnrichment = {
  cover?: string;
  episodes?: number | null;
  nextAiring?: { episode: number; airingAt: number } | null;
  trailer?: { youtubeId?: string; url: string; thumbnail?: string } | null;
  platforms: Platform[];
};

const KNOWN_STREAMING: Record<string, { name: string; region: string }> = {
  Netflix: { name: "Netflix", region: "地區未確認" },
  "Disney Plus": { name: "Disney+", region: "地區未確認" },
  "Disney+": { name: "Disney+", region: "地區未確認" },
  Crunchyroll: { name: "Crunchyroll", region: "地區未確認" },
  "Bilibili TV": { name: "Bilibili", region: "地區未確認" },
  Bilibili: { name: "Bilibili", region: "地區未確認" },
  iQIYI: { name: "愛奇藝", region: "地區未確認" },
  YouTube: { name: "YouTube", region: "地區未確認" },
  "Muse Asia": { name: "Muse 木棉花", region: "台灣" },
  "Ani-One Asia": { name: "Ani-One", region: "台灣" },
  "Bahamut Anime Crazy": { name: "巴哈姆特動畫瘋", region: "台灣" },
};

function mapTrailer(
  t: { id?: string; site?: string; thumbnail?: string } | null | undefined,
): { youtubeId?: string; url: string; thumbnail?: string } | null {
  if (!t?.id || !t?.site) return null;
  if (t.site.toLowerCase() === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(t.id)) {
    return {
      youtubeId: t.id,
      url: `https://www.youtube.com/watch?v=${t.id}`,
      thumbnail:
        t.thumbnail && /^https?:\/\//i.test(t.thumbnail)
          ? t.thumbnail
          : `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg`,
    };
  }
  return null;
}

function mapExternalLinks(
  links: Array<{ site?: string; url?: string; type?: string }> | undefined,
): Platform[] {
  if (!Array.isArray(links)) return [];
  const seen = new Set<string>();
  const out: Platform[] = [];
  for (const link of links) {
    if (link.type !== "STREAMING" || !link.url || !link.site) continue;
    try {
      const u = new URL(link.url);
      if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    } catch {
      continue;
    }
    const mapped = KNOWN_STREAMING[link.site] ?? {
      name: link.site.slice(0, 100),
      region: "地區未確認",
    };
    const key = `${mapped.name}|${link.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: mapped.name,
      url: link.url,
      region: mapped.region,
      source: "api",
    });
  }
  return out;
}

async function queryAniList(
  query: string,
  variables: Record<string, unknown>,
  cacheKey: string,
): Promise<any | null> {
  const hit = await readCache(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data;
  if (Date.now() < rateLimitedUntil) return hit?.data ?? null;
  try {
    const res = await fetch(ANILIST_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get("Retry-After"));
      rateLimitedUntil =
        Date.now() +
        Math.min(120000, Math.max(30000, Number.isFinite(retry) ? retry * 1000 : 60000));
      return hit?.data ?? null;
    }
    if (!res.ok) return hit?.data ?? null;
    const json = await res.json();
    if (!json?.data) return hit?.data ?? null;
    await writeCache(cacheKey, json.data);
    return json.data;
  } catch {
    return hit?.data ?? null;
  }
}

const DETAIL_BY_MAL = `query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME, isAdult: false) {
    id
    idMal
    episodes
    coverImage { extraLarge large }
    nextAiringEpisode { episode airingAt }
    trailer { id site thumbnail }
    externalLinks { site url type }
  }
}`;

const DETAIL_BY_SEARCH = `query ($search: String) {
  Media(search: $search, type: ANIME, isAdult: false) {
    id
    idMal
    title { native romaji english }
    episodes
    coverImage { extraLarge large }
    nextAiringEpisode { episode airingAt }
    trailer { id site thumbnail }
    externalLinks { site url type }
  }
}`;

export function parseAniListMedia(media: any): AniListEnrichment | null {
  if (!media || typeof media !== "object") return null;
  const next = media.nextAiringEpisode;
  const nextAiring =
    next &&
    Number.isInteger(next.episode) &&
    next.episode > 0 &&
    Number.isInteger(next.airingAt) &&
    next.airingAt > 0
      ? { episode: next.episode, airingAt: next.airingAt }
      : null;
  return {
    cover: media.coverImage?.extraLarge || media.coverImage?.large || undefined,
    episodes:
      typeof media.episodes === "number" && media.episodes > 0
        ? media.episodes
        : null,
    nextAiring,
    trailer: mapTrailer(media.trailer),
    platforms: mapExternalLinks(media.externalLinks),
  };
}

export async function fetchAniListDetail(
  anime: Anime,
): Promise<AniListEnrichment | null> {
  if (anime.id < 1_000_000_000) {
    const data = await queryAniList(
      DETAIL_BY_MAL,
      { idMal: anime.id },
      `anilist:mal:${anime.id}`,
    );
    return parseAniListMedia(data?.Media);
  }
  const keyword = (anime.ja || anime.title || "").trim();
  if (!keyword) return null;
  const data = await queryAniList(
    DETAIL_BY_SEARCH,
    { search: keyword },
    `anilist:q:${keyword.toLowerCase()}`,
  );
  return parseAniListMedia(data?.Media);
}

const SEASON_QUERY = `query ($year: Int, $season: MediaSeason, $page: Int, $format: MediaFormat, $genre: String) {
  Page(page: $page, perPage: 24) {
    pageInfo { total lastPage hasNextPage }
    media(type: ANIME, season: $season, seasonYear: $year, format: $format, genre: $genre, isAdult: false, sort: POPULARITY_DESC) {
      id
      idMal
      title { native romaji english }
      coverImage { extraLarge large }
      description(asHtml: false)
      genres
      episodes
      seasonYear
      season
      status
      format
      startDate { year month day }
      endDate { year month day }
      nextAiringEpisode { episode airingAt }
      externalLinks { site url type }
    }
  }
}`;

const FORMAT_MAP: Record<string, string> = {
  tv: "TV",
  movie: "MOVIE",
  ova: "OVA",
  ona: "ONA",
  special: "SPECIAL",
};

const GENRE_MAP: Record<string, string> = {
  fantasy: "Fantasy",
  romance: "Romance",
  comedy: "Comedy",
  action: "Action",
  adventure: "Adventure",
  slice: "Slice of Life",
  scifi: "Sci-Fi",
  mystery: "Mystery",
  sports: "Sports",
  horror: "Horror",
};

function fmtDate(d?: { year?: number; month?: number; day?: number } | null) {
  if (!d?.year || !d?.month || !d?.day) return null;
  return `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

export function normalizeAniListMedia(m: any): Anime {
  const airingMap: Record<string, Anime["airing"]> = {
    RELEASING: "airing",
    FINISHED: "finished",
    NOT_YET_RELEASED: "upcoming",
  };
  const seasonMap: Record<string, Season> = {
    WINTER: "winter",
    SPRING: "spring",
    SUMMER: "summer",
    FALL: "fall",
  };
  const next = m.nextAiringEpisode;
  return {
    id: m.idMal && m.idMal > 0 ? m.idMal : ANILIST_OFFSET + m.id,
    title: m.title?.romaji || m.title?.english || m.title?.native || "未命名動畫",
    zh: "",
    ja: m.title?.native || "",
    aliases: [m.title?.english, m.title?.romaji, m.title?.native].filter(
      (x): x is string => Boolean(x),
    ),
    cover: m.coverImage?.extraLarge || m.coverImage?.large || "",
    summary: (m.description || "").replace(/<[^>]+>/g, "").trim(),
    genres: Array.isArray(m.genres) ? m.genres.slice(0, 10) : [],
    episodes: typeof m.episodes === "number" && m.episodes > 0 ? m.episodes : null,
    year: m.seasonYear || m.startDate?.year || null,
    season: seasonMap[m.season] ?? null,
    start: fmtDate(m.startDate),
    end: fmtDate(m.endDate),
    airing: airingMap[m.status] ?? "unknown",
    format: m.format || "未定",
    platforms: mapExternalLinks(m.externalLinks),
    detail: false,
    nextAiring:
      next && next.episode > 0 && next.airingAt > 0
        ? { episode: next.episode, airingAt: next.airingAt }
        : null,
  };
}

export async function fetchAniListSeason(
  year: number,
  season: Season,
  page = 1,
  filters: CatalogFilters = {},
) {
  const vars: Record<string, unknown> = {
    year,
    season: season.toUpperCase(),
    page,
  };
  if (filters.format && FORMAT_MAP[filters.format])
    vars.format = FORMAT_MAP[filters.format];
  if (filters.genre && GENRE_MAP[filters.genre])
    vars.genre = GENRE_MAP[filters.genre];
  const data = await queryAniList(
    SEASON_QUERY,
    vars,
    `anilist:season:${year}:${season}:${page}:${JSON.stringify(filters)}`,
  );
  const pageData = data?.Page;
  if (!pageData?.media) return null;
  let items = (pageData.media as any[]).map(normalizeAniListMedia);
  if (filters.upcomingOnly) {
    items = items.filter((a) => a.airing === "upcoming");
  }
  const info = pageData.pageInfo ?? {};
  return {
    items,
    totalItems: typeof info.total === "number" ? info.total : items.length,
    totalPages: typeof info.lastPage === "number" ? info.lastPage : 1,
    hasNext: !!info.hasNextPage,
    warning: "Jikan 暫時無法使用，已自動切換至 AniList 資料來源。",
  };
}

export function resetAniListRateLimitForTest() {
  rateLimitedUntil = 0;
}
