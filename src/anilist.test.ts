import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { parseAniListMedia, normalizeAniListMedia } from "./anilist";

describe("AniList parser", () => {
  it("extracts nextAiring schedule, cover and safe streaming links", () => {
    const parsed = parseAniListMedia({
      episodes: 24,
      coverImage: { extraLarge: "https://s4.anilist.co/cover.jpg" },
      nextAiringEpisode: { episode: 10, airingAt: 1796200000 },
      trailer: { id: "Iftf_9t782s", site: "youtube" },
      externalLinks: [
        { site: "Netflix", url: "https://www.netflix.com/title/123", type: "STREAMING" },
        { site: "Official Site", url: "https://example.jp", type: "INFO" },
        { site: "Evil", url: "javascript:alert(1)", type: "STREAMING" },
      ],
    });
    expect(parsed).toEqual({
      cover: "https://s4.anilist.co/cover.jpg",
      episodes: 24,
      nextAiring: { episode: 10, airingAt: 1796200000 },
      trailer: {
        youtubeId: "Iftf_9t782s",
        url: "https://www.youtube.com/watch?v=Iftf_9t782s",
        thumbnail: "https://i.ytimg.com/vi/Iftf_9t782s/hqdefault.jpg",
      },
      platforms: [
        {
          name: "Netflix",
          url: "https://www.netflix.com/title/123",
          region: "地區未確認",
          source: "api",
        },
      ],
    });
  });

  it("normalizes AniList seasonal media preserving MAL ID and schedule", () => {
    const anime = normalizeAniListMedia({
      id: 154587,
      idMal: 52991,
      title: {
        native: "葬送のフリーレン",
        romaji: "Sousou no Frieren",
        english: "Frieren: Beyond Journey's End",
      },
      coverImage: { extraLarge: "https://s4.anilist.co/frieren.jpg" },
      description: "<p>A story after the journey.</p>",
      genres: ["Adventure", "Fantasy"],
      episodes: 28,
      seasonYear: 2023,
      season: "FALL",
      status: "RELEASING",
      format: "TV",
      startDate: { year: 2023, month: 9, day: 29 },
      endDate: null,
      nextAiringEpisode: { episode: 5, airingAt: 1796300000 },
      externalLinks: [
        {
          site: "Muse Asia",
          url: "https://www.youtube.com/playlist?list=123",
          type: "STREAMING",
        },
      ],
    });
    expect(anime.id).toBe(52991);
    expect(anime.ja).toBe("葬送のフリーレン");
    expect(anime.season).toBe("fall");
    expect(anime.airing).toBe("airing");
    expect(anime.start).toBe("2023-09-29");
    expect(anime.nextAiring).toEqual({ episode: 5, airingAt: 1796300000 });
    expect(anime.platforms[0]).toMatchObject({
      name: "Muse 木棉花",
      region: "台灣",
    });
  });
});
