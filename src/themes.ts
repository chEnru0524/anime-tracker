import { title as animeTitle, type Anime } from "./model";

export type ThemeSong = {
  kind: "OP" | "ED";
  index: number;
  title: string;
  artist: string;
  episodes: string;
  raw: string;
  youtubeUrl: string;
  spotifyUrl: string;
};

export type SeasonThemeGroup = {
  animeId: number;
  label: string;
  openings: ThemeSong[];
  endings: ThemeSong[];
};

export function parseThemeString(
  raw: string,
  kind: "OP" | "ED",
  fallbackIndex: number,
  animeName = "",
): ThemeSong {
  const cleaned = raw.trim();
  let rest = cleaned;
  let index = fallbackIndex;

  // Strip leading index like "1: " or "#2: "
  const idxMatch = rest.match(/^#?(\d+)\s*[:：]\s*/);
  if (idxMatch) {
    index = Number(idxMatch[1]);
    rest = rest.slice(idxMatch[0].length);
  }

  // Extract trailing episode range like "(eps 1-16)" or "(ep 12)"
  let episodes = "";
  const epMatch = rest.match(/\((?:eps?\.?\s*)([^)]+)\)\s*$/i);
  if (epMatch) {
    episodes = epMatch[1].trim();
    rest = rest.slice(0, epMatch.index).trim();
  }

  // Extract quoted title and "by Artist"
  let songTitle = rest;
  let artist = "";
  const quoted = rest.match(/^[「"'](.+?)[」"']\s*(?:by\s+(.+))?$/i);
  if (quoted) {
    songTitle = quoted[1].trim();
    artist = (quoted[2] ?? "").trim();
  } else {
    const byIdx = rest.toLowerCase().lastIndexOf(" by ");
    if (byIdx > 0) {
      songTitle = rest.slice(0, byIdx).replace(/^["'「]|["'」]$/g, "").trim();
      artist = rest.slice(byIdx + 4).trim();
    }
  }

  const ytQuery = [songTitle, artist, animeName, kind].filter(Boolean).join(" ");
  const spQuery = [songTitle, artist].filter(Boolean).join(" ");

  return {
    kind,
    index,
    title: songTitle || cleaned,
    artist,
    episodes,
    raw: cleaned,
    youtubeUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`,
    spotifyUrl: `https://open.spotify.com/search/${encodeURIComponent(spQuery)}`,
  };
}

export function parseAnimeThemes(
  themes: { openings?: string[]; endings?: string[] } | null | undefined,
  animeName = "",
): { openings: ThemeSong[]; endings: ThemeSong[] } {
  const openings = (themes?.openings ?? [])
    .filter((s) => s && s.trim())
    .map((raw, i) => parseThemeString(raw, "OP", i + 1, animeName));
  const endings = (themes?.endings ?? [])
    .filter((s) => s && s.trim())
    .map((raw, i) => parseThemeString(raw, "ED", i + 1, animeName));
  return { openings, endings };
}

export function trailerSearchUrl(anime: Anime): string {
  const q = `${animeTitle(anime)} PV 預告`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

export function extractYoutubeId(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtu.be")) {
      const id = u.pathname.replace(/^\//, "").split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : undefined;
    }
    const v = u.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const embed = u.pathname.match(/\/embed\/([A-Za-z0-9_-]{11})/);
    if (embed) return embed[1];
  } catch {
    return undefined;
  }
  return undefined;
}
