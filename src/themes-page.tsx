import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, Music, Search } from "lucide-react";
import { fetchThemesForAnime, provider } from "./api";
import { Cover, Empty, Loading } from "./components";
import {
  currentSeason,
  seasons,
  title,
  type Anime,
  type Season,
} from "./model";
import { useStore } from "./store";
import { parseAnimeThemes, type ThemeSong } from "./themes";

type LoadedEntry = {
  anime: Anime;
  seasonLabel: string;
  openings: ThemeSong[];
  endings: ThemeSong[];
};

const ALL_SEASONS: Season[] = ["winter", "spring", "summer", "fall"];

export function ThemesPage() {
  const s = useStore();
  const now = currentSeason();
  const [scope, setScope] = useState<"current" | "quarter" | "year">("current");
  const [year, setYear] = useState(now.year);
  const [season, setSeason] = useState<Season>(now.season);
  const [kind, setKind] = useState<"all" | "OP" | "ED">("all");
  const [onlyLibrary, setOnlyLibrary] = useState(false);
  const [query, setQuery] = useState("");

  const [entries, setEntries] = useState<LoadedEntry[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [fetchingThemes, setFetchingThemes] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef(0);

  const libraryIds = new Set(s.records.map((r) => r.anime.id));
  const libraryNames = new Set(
    s.records.flatMap((r) =>
      [r.anime.zh, r.anime.ja, r.anime.title]
        .filter(Boolean)
        .map((x) => x.toLowerCase()),
    ),
  );

  useEffect(() => {
    const runId = ++abortRef.current;
    let active = true;
    setEntries([]);
    setError("");
    setLoadingList(true);
    setFetchingThemes(false);
    setProgress({ done: 0, total: 0 });

    const targets: Array<{ y: number; s: Season }> =
      scope === "current"
        ? [{ y: now.year, s: now.season }]
        : scope === "quarter"
          ? [{ y: year, s: season }]
          : ALL_SEASONS.map((st) => ({ y: year, s: st }));

    void (async () => {
      try {
        const seasonResults = await Promise.allSettled(
          targets.map((t) =>
            provider.season(t.y, t.s, 1).then((res) => ({
              items: res.items,
              seasonLabel: `${t.y} ${seasons[t.s]}`,
            })),
          ),
        );
        if (!active || abortRef.current !== runId) return;
        const collected: Array<{ anime: Anime; seasonLabel: string }> = [];
        const seen = new Set<number>();
        for (const res of seasonResults) {
          if (res.status !== "fulfilled") continue;
          for (const a of res.value.items) {
            if (seen.has(a.id)) continue;
            seen.add(a.id);
            collected.push({ anime: a, seasonLabel: res.value.seasonLabel });
          }
        }
        setLoadingList(false);
        setProgress({ done: 0, total: collected.length });
        if (!collected.length) return;

        setFetchingThemes(true);
        let cursor = 0;
        let done = 0;
        const workerCount = Math.min(4, collected.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < collected.length) {
              if (!active || abortRef.current !== runId) return;
              const { anime, seasonLabel } = collected[cursor++];
              try {
                const raw = await fetchThemesForAnime(anime);
                if (!active || abortRef.current !== runId) return;
                const parsed = parseAnimeThemes(raw, title(anime));
                if (parsed.openings.length || parsed.endings.length) {
                  setEntries((prev) => [
                    ...prev,
                    {
                      anime,
                      seasonLabel,
                      openings: parsed.openings,
                      endings: parsed.endings,
                    },
                  ]);
                }
              } catch {
                /* Skip individual failures so the rest of the season still loads. */
              }
              done++;
              if (active && abortRef.current === runId)
                setProgress({ done, total: collected.length });
            }
          }),
        );
      } catch (e) {
        if (active && abortRef.current === runId) {
          setError(
            e instanceof Error ? e.message : "無法載入動畫清單，請稍後重試。",
          );
        }
      } finally {
        if (active && abortRef.current === runId) {
          setLoadingList(false);
          setFetchingThemes(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [scope, year, season, now.year, now.season]);

  const q = query.trim().toLowerCase();
  const filtered = entries
    .filter((entry) => {
      if (!onlyLibrary) return true;
      return (
        libraryIds.has(entry.anime.id) ||
        [entry.anime.zh, entry.anime.ja, entry.anime.title].some(
          (x) => x && libraryNames.has(x.toLowerCase()),
        )
      );
    })
    .map((entry) => {
      const songs = [
        ...(kind === "ED" ? [] : entry.openings),
        ...(kind === "OP" ? [] : entry.endings),
      ].filter((song) => {
        if (!q) return true;
        return [
          title(entry.anime),
          entry.anime.ja,
          entry.anime.title,
          song.title,
          song.artist,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });
      return { ...entry, songs };
    })
    .filter((entry) => entry.songs.length > 0);

  const totalSongs = filtered.reduce((sum, e) => sum + e.songs.length, 0);

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">OPENINGS &amp; ENDINGS</p>
          <h1>
            主題曲 OP / ED{" "}
            <span className="heading-count">{totalSongs}</span>
          </h1>
          <p className="subtitle">
            一次瀏覽本季或全年的動畫 OP 與 ED，支援單季多首與歌手搜尋。
          </p>
        </div>
      </div>

      <div className="filters">
        <label>
          時間範圍
          <select
            aria-label="主題曲時間範圍"
            value={scope}
            onChange={(e) =>
              setScope(e.target.value as "current" | "quarter" | "year")
            }
          >
            <option value="current">
              本季新番（{now.year} {seasons[now.season]}）
            </option>
            <option value="quarter">指定季度</option>
            <option value="year">整年全部（四季合併）</option>
          </select>
        </label>
        {scope !== "current" && (
          <label>
            年份
            <select
              aria-label="主題曲年份"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => now.year + 1 - i).map(
                (y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ),
              )}
            </select>
          </label>
        )}
        {scope === "quarter" && (
          <label>
            季度
            <select
              aria-label="主題曲季度"
              value={season}
              onChange={(e) => setSeason(e.target.value as Season)}
            >
              {Object.entries(seasons).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          曲目類型
          <select
            aria-label="曲目類型"
            value={kind}
            onChange={(e) => setKind(e.target.value as "all" | "OP" | "ED")}
          >
            <option value="all">全部（OP + ED）</option>
            <option value="OP">僅看 OP（片頭曲）</option>
            <option value="ED">僅看 ED（片尾曲）</option>
          </select>
        </label>
        <label className="filter-search">
          <Search size={17} />
          <input
            aria-label="搜尋動畫、歌名或歌手"
            placeholder="搜尋動畫、歌名或歌手…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="theme-lib-toggle">
          <input
            type="checkbox"
            checked={onlyLibrary}
            onChange={(e) => setOnlyLibrary(e.target.checked)}
          />
          僅看我的收藏
        </label>
      </div>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {(fetchingThemes || progress.total > 0) && (
        <div className="results-heading">
          <span>
            {fetchingThemes
              ? `正在逐部載入主題曲（${progress.done} / ${progress.total} 部）…`
              : `已完成載入（共 ${filtered.length} 部動畫、${totalSongs} 首主題曲）`}
          </span>
          {fetchingThemes && (
            <button
              onClick={() => {
                abortRef.current++;
                setFetchingThemes(false);
              }}
            >
              停止載入
            </button>
          )}
        </div>
      )}

      {loadingList ? (
        <Loading />
      ) : filtered.length ? (
        <div className="themes-directory">
          {filtered.map((entry) => (
            <article className="theme-anime-card" key={entry.anime.id}>
              <Link
                className="theme-anime-poster"
                to={`/anime/${entry.anime.id}`}
                state={{ anime: entry.anime }}
              >
                <Cover anime={entry.anime} />
              </Link>
              <div className="theme-anime-body">
                <div className="theme-anime-head">
                  <Link
                    to={`/anime/${entry.anime.id}`}
                    state={{ anime: entry.anime }}
                  >
                    <h2>{title(entry.anime)}</h2>
                  </Link>
                  <span className="season-pill">{entry.seasonLabel}</span>
                </div>
                <ul className="theme-song-list">
                  {entry.songs.map((song, idx) => (
                    <li className="theme-song-row" key={`${song.kind}-${idx}`}>
                      <span
                        className={`theme-badge ${song.kind === "OP" ? "op" : "ed"}`}
                      >
                        {song.kind}
                        {song.index}
                      </span>
                      <div className="theme-song-info">
                        <b>{song.title}</b>
                        <span>
                          {song.artist || "歌手未標示"}
                          {song.episodes ? ` · 第 ${song.episodes} 集` : ""}
                        </span>
                      </div>
                      <div className="theme-song-links">
                        <a
                          href={song.youtubeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          YouTube <ExternalLink size={12} />
                        </a>
                        <a
                          href={song.spotifyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Spotify <ExternalLink size={12} />
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>
      ) : !fetchingThemes ? (
        <Empty
          heading="目前沒有符合條件的主題曲"
          message="試試切換不同季度、年份或清除篩選條件。"
          action={false}
        />
      ) : (
        <Loading />
      )}
    </>
  );
}

export { Music };
