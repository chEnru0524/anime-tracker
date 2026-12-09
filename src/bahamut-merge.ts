import { type RecordEntry, recordSchema, newRecord } from "./model";
import { type WatchEvent, type Binding } from "./bahamut-schema";
export function matchingBinding(event: WatchEvent, bindings: Binding[]) {
  const matches = bindings.filter(
    (b) =>
      b.seriesId === event.seriesId &&
      event.episode !== null &&
      event.episode >= b.from &&
      event.episode <= b.to,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
const BAHAMUT_SUMMARY_PREFIX = "由動畫瘋觀看紀錄建立；";
function bahamutSummary(cover: string, episodes: number | null) {
  const missing = [
    !cover && "封面",
    "季度",
    episodes === null && "總集數",
  ].filter(Boolean);
  return `${BAHAMUT_SUMMARY_PREFIX}${missing.join("、")}尚未補充。`;
}
function withBahamutMeta(
  record: RecordEntry,
  event: WatchEvent,
  binding?: Binding,
  minEpisodes = 0,
): RecordEntry {
  const cover = record.anime.cover || event.cover || "";
  let episodes = record.anime.episodes;
  if (record.anime.bahamutSeriesId) {
    if (event.totalEpisodes != null) {
      episodes = Math.max(
        episodes ?? 0,
        event.totalEpisodes,
        record.progress,
        minEpisodes,
      );
    } else if (episodes !== null && minEpisodes > episodes) {
      episodes = Math.max(episodes, record.progress, minEpisodes);
    }
  } else if (
    episodes === null &&
    (!binding || binding.offset === 0) &&
    event.totalEpisodes != null &&
    event.totalEpisodes >= Math.max(record.progress, minEpisodes)
  ) {
    episodes = event.totalEpisodes;
  }
  const summary =
    record.anime.bahamutSeriesId &&
    record.anime.summary.startsWith(BAHAMUT_SUMMARY_PREFIX)
      ? bahamutSummary(cover, episodes)
      : record.anime.summary;
  if (
    cover === record.anime.cover &&
    episodes === record.anime.episodes &&
    summary === record.anime.summary
  )
    return record;
  return {
    ...record,
    anime: {
      ...record.anime,
      cover,
      episodes,
      summary,
    },
  };
}
export function bahamutRecordId(seriesId: string) {
  const id = 2_000_000_000_000 + Number(seriesId);
  if (!Number.isSafeInteger(id) || Number(seriesId) >= 1_000_000_000_000)
    throw new Error("無法識別動畫瘋作品編號");
  return id;
}
export function bahamutRecord(event: WatchEvent): RecordEntry {
  const id = bahamutRecordId(event.seriesId);
  const cover = event.cover ?? "";
  const episodes = event.totalEpisodes ?? null;
  return newRecord(
    {
      id,
      bahamutSeriesId: event.seriesId,
      title: event.title,
      zh: event.title,
      ja: "",
      aliases: [],
      cover,
      summary: bahamutSummary(cover, episodes),
      genres: [],
      episodes,
      year: null,
      season: null,
      start: null,
      end: null,
      airing: "unknown",
      format: "未定",
      platforms: [],
      detail: true,
    },
    "watching",
  );
}
export function backfillBahamutMeta(
  record: RecordEntry,
  event: WatchEvent,
  binding?: Binding,
): RecordEntry | null {
  const next = withBahamutMeta(record, event, binding, record.progress);
  return next === record ? null : recordSchema.parse(next);
}
export function mergeWatch(
  record: RecordEntry,
  event: WatchEvent,
  binding: Binding,
  explicitEpisode?: number,
): RecordEntry {
  const episode =
    explicitEpisode ??
    (event.episode === null ? NaN : event.episode + binding.offset);
  const enriched = withBahamutMeta(
    record,
    event,
    binding,
    Number.isInteger(episode) && episode > 0 ? episode : 0,
  );
  if (
    !Number.isInteger(episode) ||
    episode < 1 ||
    episode > 100000 ||
    (enriched.anime.episodes !== null && episode > enriched.anime.episodes)
  )
    throw new Error("對應集數超出總集數，請檢查季度與集數偏移。");
  const progress = Math.max(enriched.progress, episode);
  const lastWatched = !event.watchedAt
    ? enriched.lastWatched
    : !enriched.lastWatched || event.watchedAt > enriched.lastWatched
      ? event.watchedAt
      : enriched.lastWatched;
  const list = [
    {
      name: "巴哈姆特動畫瘋",
      url: event.videoId
        ? `https://ani.gamer.com.tw/animeVideo.php?sn=${event.videoId}`
        : "https://ani.gamer.com.tw/",
      region: "台灣",
      source: "manual" as const,
    },
  ];
  return recordSchema.parse({
    ...enriched,
    progress,
    lastWatched,
    customPlatforms: list,
    status: enriched.status === "planned" ? "watching" : enriched.status,
  });
}
