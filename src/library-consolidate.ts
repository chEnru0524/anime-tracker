import { provider } from "./api";
import { emptySyncState, type Binding } from "./bahamut-schema";
import { db, saveRecord } from "./db";
import {
  clampProgress,
  recordSchema,
  title,
  type Anime,
  type Platform,
  type RecordEntry,
  type Status,
} from "./model";

const CN_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseCnOrArabic(raw: string): number | null {
  const s = raw.trim().normalize("NFKC");
  if (/^\d+$/.test(s)) return Number(s);
  if (s in CN_NUM) return CN_NUM[s];
  if (s.startsWith("十") && s.length === 2 && s[1] in CN_NUM)
    return 10 + CN_NUM[s[1]];
  return null;
}

const TRAILING_PATTERNS = [
  /\s*[\[(（【][^\]\)）】]{1,24}[\])）】]\s*$/u,
  /\s*(?:第[0-9一二三四五六七八九十百兩、,，\-~～]+\s*[季期部章篇])\s*$/u,
  /\s*(?:最終[季期章篇]|完結[篇章]?|[上下前後]半?季|[上下前後]篇|續篇?)\s*$/u,
  /\s*(?:(?:the\s+)?final\s+season|season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*(?:\d+|[ivx]+)|cour\s*\d+)\s*$/iu,
  /(?<=[\s:：\-－])S\d{1,2}\s*$/iu,
  /(?<=[\s:：\-－])(?:II|III|IV|V|VI)\s*$/u,
  /[\s:：\-－—~～·・]+$/u,
];

export function seriesBaseTitle(raw: string): string {
  let s = raw.normalize("NFKC").trim();
  for (let i = 0; i < 8; i++) {
    let next = s;
    for (const re of TRAILING_PATTERNS) next = next.replace(re, "").trim();
    if (next === s) break;
    s = next;
  }
  return s || raw.trim();
}

export function seriesKey(raw: string): string {
  return seriesBaseTitle(raw)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function candidateTitles(a: Anime): string[] {
  return [a.zh, a.ja, a.title, ...a.aliases].filter(
    (x): x is string => typeof x === "string" && x.trim().length > 0,
  );
}

function stripTrailingSeasonDigit(raw: string): string | null {
  const base = seriesBaseTitle(raw);
  const m = base.match(/^(.+?)\s+([2-9])$/);
  return m ? m[1].trim() : null;
}

type SeasonInfo = {
  season: number;
  part: number;
  explicit: boolean;
};

function extractSeasonInfo(a: Anime): SeasonInfo {
  const texts = [a.zh, a.title, a.ja].filter(Boolean);
  let season = 1;
  let part = 1;
  let explicit = false;

  for (const raw of texts) {
    const s = raw.normalize("NFKC");
    const cnSeason = s.match(/第\s*([0-9一二三四五六七八九十]+)\s*[季期部]/u);
    if (cnSeason) {
      const n = parseCnOrArabic(cnSeason[1]);
      if (n && n >= 1) {
        season = Math.max(season, n);
        explicit = true;
      }
    }
    const enSeason =
      s.match(/season\s*(\d+)/i) ||
      s.match(/(\d+)(?:st|nd|rd|th)\s+season/i) ||
      s.match(/(?:^|[\s:：\-－])S(\d{1,2})\b/i);
    if (enSeason) {
      const n = Number(enSeason[1]);
      if (n >= 1 && n <= 50) {
        season = Math.max(season, n);
        explicit = true;
      }
    }
    const roman = s.match(/(?<=[\s:：\-－])(II|III|IV|V|VI)\s*$/);
    if (roman) {
      const map: Record<string, number> = { II: 2, III: 3, IV: 4, V: 5, VI: 6 };
      season = Math.max(season, map[roman[1]] ?? 1);
      explicit = true;
    }
    if (/最終[季期]|final\s+season/i.test(s)) {
      season = Math.max(season, 99);
      explicit = true;
    }
    const partMatch =
      s.match(/part\s*(\d+)/i) ||
      s.match(/cour\s*(\d+)/i) ||
      s.match(/第\s*([0-9一二三四五六七八九十]+)\s*[章篇]/u);
    if (partMatch) {
      const n = parseCnOrArabic(partMatch[1]);
      if (n && n >= 1) {
        part = Math.max(part, n);
        explicit = true;
      }
    } else if (/後半?季|後篇|下篇/u.test(s)) {
      part = Math.max(part, 2);
      explicit = true;
    }
    const trailingDigit = seriesBaseTitle(s).match(/\s+([2-9])$/);
    if (!explicit && trailingDigit) {
      season = Math.max(season, Number(trailingDigit[1]));
      explicit = true;
    }
  }
  return { season, part, explicit };
}

export function planConsolidation(records: RecordEntry[]) {
  const parent = records.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  const union = (a: number, b: number) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const keyToIndex = new Map<string, number>();
  const allKeys: string[][] = records.map((r) => {
    const keys = new Set<string>();
    for (const t of candidateTitles(r.anime)) {
      const k = seriesKey(t);
      if (k.length >= 2) keys.add(k);
    }
    return [...keys];
  });

  records.forEach((_, idx) => {
    for (const k of allKeys[idx]) {
      const prev = keyToIndex.get(k);
      if (prev !== undefined) union(prev, idx);
      else keyToIndex.set(k, idx);
    }
  });

  // Also match trailing Arabic digits ("Title 2") when the base "Title" exists in the library.
  records.forEach((r, idx) => {
    for (const t of candidateTitles(r.anime)) {
      const stripped = stripTrailingSeasonDigit(t);
      if (!stripped) continue;
      const k = seriesKey(stripped);
      const prev = keyToIndex.get(k);
      if (prev !== undefined) union(prev, idx);
    }
  });

  const buckets = new Map<number, RecordEntry[]>();
  records.forEach((r, idx) => {
    const root = find(idx);
    const list = buckets.get(root) ?? [];
    list.push(r);
    buckets.set(root, list);
  });

  const groups = [...buckets.values()].filter((g) => g.length > 1);
  const removedCount = groups.reduce((sum, g) => sum + (g.length - 1), 0);
  return { groups, mergedCount: groups.length, removedCount };
}

function primaryScore(r: RecordEntry): number {
  const info = extractSeasonInfo(r.anime);
  let score = 0;
  if (!r.anime.bahamutSeriesId) score += 1000;
  if (r.anime.id < 1_000_000_000) score += 100;
  if (r.anime.cover) score += 50;
  if (r.anime.zh) score += 20;
  if (r.anime.ja) score += 10;
  if (info.season === 1 && info.part === 1) score += 40;
  if (r.anime.year) score += Math.max(0, 2100 - r.anime.year) * 0.01;
  return score;
}

function mergeStatus(group: RecordEntry[], progress: number, episodes: number | null): Status {
  const set = new Set(group.map((r) => r.status));
  if (set.has("watching")) return "watching";
  if (set.size === 1) return group[0].status;
  if (set.has("completed") && (set.has("planned") || set.has("paused")))
    return "watching";
  if (episodes !== null && progress >= episodes && set.has("completed"))
    return "completed";
  for (const st of ["paused", "planned", "completed", "dropped"] as Status[]) {
    if (set.has(st)) return st;
  }
  return group[0].status;
}

function dedupePlatforms(lists: Platform[][]): Platform[] {
  const seen = new Set<string>();
  const out: Platform[] = [];
  for (const list of lists) {
    for (const p of list) {
      const k = `${p.name}|${p.url}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(p);
    }
  }
  return out.slice(0, 100);
}

export function mergeRecordGroup(group: RecordEntry[]): {
  merged: RecordEntry;
  removedIds: number[];
  seasonOffsets: Map<number, number>;
} {
  const sorted = [...group].sort((a, b) => primaryScore(b) - primaryScore(a));
  const primary = sorted[0];

  // Bucket into distinct season slots so duplicates take max() while separate seasons sum().
  const slots = new Map<
    string,
    { order: number; records: RecordEntry[] }
  >();
  for (const r of group) {
    const info = extractSeasonInfo(r.anime);
    const slotKey =
      !info.explicit && r.anime.year && !r.anime.bahamutSeriesId
        ? `s:${info.season}:p:${info.part}:y:${r.anime.year}:${r.anime.season ?? ""}`
        : `s:${info.season}:p:${info.part}`;
    const order =
      info.season * 10000 + info.part * 100 + ((r.anime.year ?? 2100) % 100);
    const existing = slots.get(slotKey);
    if (existing) {
      existing.records.push(r);
      existing.order = Math.min(existing.order, order);
    } else {
      slots.set(slotKey, { order, records: [r] });
    }
  }

  // If there is an un-dated s:1:p:1 Bahamut record alongside a dated s:1:p:1:y:... record,
  // treat them as duplicates of Season 1 rather than separate seasons.
  const genericS1 = slots.get("s:1:p:1");
  if (genericS1) {
    const datedS1 = [...slots.entries()]
      .filter(([k]) => k.startsWith("s:1:p:1:y:"))
      .sort((a, b) => a[1].order - b[1].order)[0];
    if (datedS1) {
      datedS1[1].records.push(...genericS1.records);
      slots.delete("s:1:p:1");
    }
  }

  const orderedSlots = [...slots.values()].sort((a, b) => a.order - b.order);
  const seasonOffsets = new Map<number, number>();
  let totalEpisodes: number | null = 0;
  let totalProgress = 0;
  let cumulativeOffset = 0;

  for (const slot of orderedSlots) {
    const knownEps = slot.records
      .map((r) => r.anime.episodes)
      .filter((e): e is number => e !== null);
    const slotEp = knownEps.length ? Math.max(...knownEps) : null;
    const slotProg = Math.max(...slot.records.map((r) => r.progress));
    for (const r of slot.records) seasonOffsets.set(r.anime.id, cumulativeOffset);
    if (slotEp === null || totalEpisodes === null) totalEpisodes = null;
    else totalEpisodes += slotEp;
    totalProgress += slotProg;
    cumulativeOffset += slotEp ?? slotProg;
  }

  const progress = clampProgress(totalProgress, totalEpisodes);
  const status = mergeStatus(group, progress, totalEpisodes);

  const isMultiSeason = orderedSlots.length > 1;
  const bestZhRaw =
    sorted.find((r) => r.anime.zh)?.anime.zh ?? primary.anime.zh;
  const bestTitleRaw = primary.anime.title;
  const zh = isMultiSeason && bestZhRaw ? seriesBaseTitle(bestZhRaw) : bestZhRaw;
  const baseTitle = isMultiSeason
    ? seriesBaseTitle(bestTitleRaw)
    : bestTitleRaw;
  const ja = sorted.find((r) => r.anime.ja)?.anime.ja ?? primary.anime.ja;
  const cover =
    sorted.find((r) => r.anime.cover)?.anime.cover ?? primary.anime.cover;
  const summary =
    sorted.find(
      (r) =>
        r.anime.summary &&
        !r.anime.summary.startsWith("由動畫瘋觀看紀錄建立；"),
    )?.anime.summary ??
    sorted.find((r) => r.anime.summary)?.anime.summary ??
    "";
  const genres = [...new Set(group.flatMap((r) => r.anime.genres))].slice(
    0,
    100,
  );
  const aliases = [
    ...new Set(
      group.flatMap((r) => [
        r.anime.title,
        r.anime.zh,
        r.anime.ja,
        ...r.anime.aliases,
      ]),
    ),
  ]
    .filter((x) => x && x !== baseTitle && x !== zh && x !== ja)
    .slice(0, 100);

  const customLists = group
    .map((r) => r.customPlatforms)
    .filter((p): p is Platform[] => p !== null);
  const customPlatforms = customLists.length
    ? dedupePlatforms(customLists)
    : null;
  const apiPlatforms = dedupePlatforms(group.map((r) => r.anime.platforms));

  const ratings = group
    .map((r) => r.rating)
    .filter((n): n is number => n !== null);
  const rating = primary.rating ?? (ratings.length ? Math.max(...ratings) : null);

  const notes = [
    ...new Set(group.map((r) => r.notes.trim()).filter(Boolean)),
  ]
    .join("\n\n")
    .slice(0, 20000);

  const addedAt = group
    .map((r) => r.addedAt)
    .sort((a, b) => a.localeCompare(b))[0];
  const watchedDates = group
    .map((r) => r.lastWatched)
    .filter((d): d is string => d !== null)
    .sort((a, b) => b.localeCompare(a));
  const lastWatched = watchedDates[0] ?? null;
  const completedDates = group
    .map((r) => r.completedAt)
    .filter((d): d is string => d !== null)
    .sort((a, b) => b.localeCompare(a));
  const completedAt =
    status === "completed"
      ? (completedDates[0] ?? new Date().toISOString())
      : null;

  const years = group
    .map((r) => r.anime.year)
    .filter((y): y is number => y !== null);
  const earliestYear = years.length ? Math.min(...years) : primary.anime.year;
  const earliestWithYear = group.find((r) => r.anime.year === earliestYear);

  const mergedAnime: Anime = {
    ...primary.anime,
    title: baseTitle || primary.anime.title,
    zh,
    ja,
    aliases,
    cover,
    summary,
    genres,
    episodes: totalEpisodes,
    year: earliestYear,
    season: earliestWithYear?.anime.season ?? primary.anime.season,
    start: earliestWithYear?.anime.start ?? primary.anime.start,
    platforms: apiPlatforms,
  };

  const merged = recordSchema.parse({
    ...primary,
    anime: mergedAnime,
    status,
    progress,
    rating,
    notes,
    addedAt,
    lastWatched,
    completedAt,
    customPlatforms,
  });

  const removedIds = group
    .map((r) => r.anime.id)
    .filter((id) => id !== primary.anime.id);

  return { merged, removedIds, seasonOffsets };
}

export async function consolidateLibraryInDb() {
  const tx = (await db).transaction(["records", "bahamut"], "readwrite");
  const records = await tx.objectStore("records").getAll();
  const state =
    (await tx.objectStore("bahamut").get("state")) ?? emptySyncState();
  const plan = planConsolidation(records);

  const idRedirect = new Map<number, { targetId: number; offsetDelta: number }>();
  const newBindings: Binding[] = [];

  for (const group of plan.groups) {
    const { merged, removedIds, seasonOffsets } = mergeRecordGroup(group);
    await tx.objectStore("records").put(merged);
    for (const oldId of removedIds) {
      await tx.objectStore("records").delete(oldId);
      idRedirect.set(oldId, {
        targetId: merged.anime.id,
        offsetDelta: seasonOffsets.get(oldId) ?? 0,
      });
    }
    // Bind merged-away Bahamut series to the consolidated record so future watches don't re-duplicate.
    for (const r of group) {
      if (
        r.anime.bahamutSeriesId &&
        r.anime.id !== merged.anime.id &&
        !state.bindings.some((b) => b.seriesId === r.anime.bahamutSeriesId)
      ) {
        const offset = seasonOffsets.get(r.anime.id) ?? 0;
        const maxEp = r.anime.episodes ?? 100000;
        newBindings.push({
          seriesId: r.anime.bahamutSeriesId,
          animeId: merged.anime.id,
          from: 1,
          to: Math.max(1, maxEp),
          offset,
        });
      }
    }
  }

  if (idRedirect.size || newBindings.length) {
    state.bindings = state.bindings.map((b) => {
      const redir = idRedirect.get(b.animeId);
      if (!redir) return b;
      return {
        ...b,
        animeId: redir.targetId,
        offset: b.offset + redir.offsetDelta,
      };
    });
    for (const nb of newBindings) {
      if (!state.bindings.some((b) => b.seriesId === nb.seriesId))
        state.bindings.push(nb);
    }
    await tx.objectStore("bahamut").put(state, "state");
  }

  const finalRecords = await tx.objectStore("records").getAll();
  await tx.done;

  if (typeof BroadcastChannel !== "undefined") {
    const c = new BroadcastChannel("yoru");
    c.postMessage("changed");
    c.close();
  }

  return {
    mergedGroups: plan.mergedCount,
    removedCount: plan.removedCount,
    records: finalRecords,
  };
}

function pickBestSearchMatch(record: RecordEntry, items: Anime[]): Anime | null {
  if (!items.length) return null;
  const targetKeys = new Set(
    candidateTitles(record.anime)
      .map(seriesKey)
      .filter((k) => k.length >= 2),
  );
  const exact = items.find(
    (item) =>
      item.cover &&
      candidateTitles(item).some((t) => targetKeys.has(seriesKey(t))),
  );
  if (exact) return exact;
  return items.find((item) => item.cover) ?? items[0];
}

export async function refreshAllCovers(
  records: RecordEntry[],
  onProgress?: (done: number, total: number, currentTitle: string) => void,
): Promise<{ updated: number; failed: number }> {
  let updated = 0;
  let failed = 0;
  const total = records.length;

  for (let i = 0; i < total; i++) {
    const r = records[i];
    const name = title(r.anime);
    onProgress?.(i, total, name);
    try {
      let fetched: Anime | null = null;
      if (!r.anime.bahamutSeriesId) {
        const res = await provider.detail(r.anime.id);
        fetched = res.anime;
      } else {
        const query = seriesBaseTitle(name);
        const res = await provider.search(query, 1);
        fetched = pickBestSearchMatch(r, res.items);
      }
      if (!fetched) continue;

      const nextCover = fetched.cover || r.anime.cover;
      const nextEpisodes =
        r.anime.episodes !== null
          ? r.anime.episodes
          : fetched.episodes !== null && fetched.episodes >= r.progress
            ? fetched.episodes
            : null;
      const nextZh = r.anime.zh || fetched.zh;
      const nextJa = r.anime.ja || fetched.ja;
      const nextSummary =
        !r.anime.summary ||
        r.anime.summary.startsWith("由動畫瘋觀看紀錄建立；")
          ? fetched.summary || r.anime.summary
          : r.anime.summary;
      const nextGenres = r.anime.genres.length
        ? r.anime.genres
        : fetched.genres;
      const nextPlatforms = fetched.platforms.length
        ? dedupePlatforms([r.anime.platforms, fetched.platforms])
        : r.anime.platforms;

      if (
        nextCover !== r.anime.cover ||
        nextEpisodes !== r.anime.episodes ||
        nextZh !== r.anime.zh ||
        nextJa !== r.anime.ja ||
        nextSummary !== r.anime.summary ||
        nextGenres.length !== r.anime.genres.length ||
        nextPlatforms.length !== r.anime.platforms.length
      ) {
        const nextRecord = recordSchema.parse({
          ...r,
          anime: {
            ...r.anime,
            cover: nextCover,
            episodes: nextEpisodes,
            zh: nextZh,
            ja: nextJa,
            summary: nextSummary,
            genres: nextGenres,
            platforms: nextPlatforms,
          },
        });
        await saveRecord(nextRecord);
        updated++;
      }
    } catch {
      failed++;
    }
  }
  onProgress?.(total, total, "");
  if (typeof BroadcastChannel !== "undefined") {
    const c = new BroadcastChannel("yoru");
    c.postMessage("changed");
    c.close();
  }
  return { updated, failed };
}
