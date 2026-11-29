import { aniVideoId, type WatchEvent } from "./bahamut-schema";
export function integerEpisode(label: string) {
  const s = label.trim().normalize("NFKC");
  return /^\d+$/.test(s) && Number(s) > 0 && Number(s) <= 100000
    ? Number(s)
    : null;
}
export function safeCoverUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  const candidate = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  try {
    const u = new URL(candidate);
    if (
      (u.protocol !== "https:" && u.protocol !== "http:") ||
      !u.hostname ||
      u.href.length > 3000
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
function extractCover(root: ParentNode, selectors: string[]): string | null {
  for (const selector of selectors) {
    const el = root.querySelector(selector);
    if (!el) continue;
    const raw =
      el.tagName === "META"
        ? el.getAttribute("content")
        : el.getAttribute("data-src") ||
          el.getAttribute("src") ||
          (el as HTMLImageElement).currentSrc;
    const url = safeCoverUrl(raw);
    if (url) return url;
  }
  return null;
}
function extractSeasonTotalEpisodes(
  doc: Document,
  selected: Element | null,
): number | null {
  const container = selected?.closest("ul") ?? doc.querySelector(".season");
  if (!container) return null;
  const numbers = [...container.querySelectorAll("a[data-ani-video-sn]")]
    .map((a) => integerEpisode(a.textContent ?? ""))
    .filter((n): n is number => n !== null);
  return numbers.length ? Math.max(...numbers) : null;
}
export function parseVideoApiMeta(payload: unknown): {
  cover: string | null;
  totalEpisodes: number | null;
} {
  const anime = (payload as { data?: { anime?: Record<string, unknown> } })
    ?.data?.anime;
  if (!anime || typeof anime !== "object")
    return { cover: null, totalEpisodes: null };
  const cover = safeCoverUrl(
    typeof anime.cover === "string" ? anime.cover : null,
  );
  const candidates: number[] = [];
  if (
    typeof anime.totalEpisode === "number" &&
    Number.isInteger(anime.totalEpisode) &&
    anime.totalEpisode >= 1 &&
    anime.totalEpisode <= 100000
  )
    candidates.push(anime.totalEpisode);
  const mainEpisodes = (
    anime.episodes as Record<string, Array<{ episode?: unknown }>> | undefined
  )?.["0"];
  if (Array.isArray(mainEpisodes)) {
    for (const item of mainEpisodes) {
      const ep = integerEpisode(String(item?.episode ?? ""));
      if (ep !== null) candidates.push(ep);
    }
  }
  return {
    cover,
    totalEpisodes: candidates.length ? Math.max(...candidates) : null,
  };
}
export function playbackIdentity(doc: Document, href: string) {
  const videoId = aniVideoId(href);
  const selected = doc.querySelector(".season .playing a[data-ani-video-sn]");
  const heading = doc.querySelector(".anime_name h1")?.textContent?.trim();
  const series = doc
    .querySelector('.anime_name button[onclick*="toggleGather"]')
    ?.getAttribute("onclick")
    ?.match(/toggleGather\(\s*\d+\s*,\s*(\d+)/)?.[1];
  if (
    !videoId ||
    !series ||
    !heading ||
    selected?.getAttribute("data-ani-video-sn") !== videoId
  )
    return null;
  const episodeLabel = selected.textContent?.trim() ?? "";
  const cover = extractCover(doc, [
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
    ".anime-pic img",
    ".data_img img",
    ".anime_info img",
  ]);
  const totalEpisodes = extractSeasonTotalEpisodes(doc, selected);
  return {
    seriesId: series,
    videoId,
    title: heading.replace(/\s*\[[^\]]+\]\s*$/, "").slice(0, 500),
    episode: integerEpisode(episodeLabel),
    episodeLabel: episodeLabel.slice(0, 100),
    cover,
    totalEpisodes,
  };
}
export function watchedRatio(
  ranges: Array<[number, number]>,
  duration: number,
) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const sorted = ranges
    .filter(
      ([a, b]) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b > a,
    )
    .map(([a, b]) => [a, Math.min(b, duration)])
    .sort((a, b) => a[0] - b[0]);
  let end = 0,
    total = 0;
  for (const [a, b] of sorted) {
    if (b > Math.max(a, end)) total += b - Math.max(a, end);
    end = Math.max(end, b);
  }
  return Math.min(1, total / duration);
}
export function mergeRanges(
  ranges: Array<[number, number]>,
): Array<[number, number]> {
  const compact: Array<[number, number]> = [];
  for (const [a, b] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const tail = compact.at(-1);
    if (tail && a <= tail[1] + 0.1) tail[1] = Math.max(tail[1], b);
    else compact.push([a, b]);
  }
  return compact;
}
// Only read display dates. Never substitute import time for an unknown watch time.
export function displayWatchDate(
  text: string,
  now = new Date(),
): string | null {
  const absolute = text
    .trim()
    .match(/^(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})$/);
  if (absolute) {
    const [, y, m, d, h, min] = absolute;
    const date = new Date(+y, +m - 1, +d, +h, +min);
    return Number.isNaN(+date) ? null : date.toISOString();
  }
  const relative = text.trim().match(/^(昨天|前天)\s+(\d{2}):(\d{2})$/);
  if (relative) {
    const d = new Date(now);
    d.setDate(d.getDate() - (relative[1] === "昨天" ? 1 : 2));
    d.setHours(+relative[2], +relative[3], 0, 0);
    return d.toISOString();
  }
  const elapsed = text.trim().match(/^(\d+)\s*(分前|小時前)$/);
  if (elapsed)
    return new Date(
      +now - Number(elapsed[1]) * (elapsed[2] === "分前" ? 60000 : 3600000),
    ).toISOString();
  return null;
}
export function historyEvents(
  doc: Document,
  threshold: number,
  now = new Date(),
): WatchEvent[] {
  return [
    ...doc.querySelectorAll(".history-wrapper .user-watch-list .anime-card"),
  ].flatMap((card) => {
    const seriesId = card
      .querySelector("[data-anime-sn]")
      ?.getAttribute("data-anime-sn");
    const title = card
      .querySelector(".history-anime-title")
      ?.textContent?.trim();
    const episodeLabel =
      card.querySelector(".user-lastwatch")?.textContent?.trim() ?? "";
    if (!seriesId || !/^\d+$/.test(seriesId) || !title) return [];
    const href = card.querySelector("a.play-btn")?.getAttribute("href") ?? "";
    const videoId = aniVideoId(href);
    const cover = extractCover(card, ["img"]);
    const width = (
      card.querySelector(".progress-bar .progress") as HTMLElement | null
    )?.style.width;
    const ratio =
      width && /^\d+(\.\d+)?%$/.test(width)
        ? Math.min(1, parseFloat(width) / 100)
        : null;
    const detail = [
      ...doc.querySelectorAll(
        `.user-watchTime-list[data-anime-sn="${seriesId}"] a`,
      ),
    ].find(
      (a) => videoId && aniVideoId(a.getAttribute("href") ?? "") === videoId,
    );
    const watchedAt = displayWatchDate(
      detail?.querySelector(".date")?.textContent ?? "",
      now,
    );
    return [
      {
        id: `history:${seriesId}:${videoId ?? episodeLabel}:${watchedAt ?? "unknown"}:${ratio}`,
        kind: "history" as const,
        seriesId,
        videoId,
        title: title.slice(0, 500),
        episode: integerEpisode(episodeLabel),
        episodeLabel: episodeLabel.slice(0, 100),
        cover,
        totalEpisodes: null,
        watchedAt,
        capturedAt: now.toISOString(),
        ratio,
        threshold,
        evidence: "site-history" as const,
      },
    ];
  });
}
