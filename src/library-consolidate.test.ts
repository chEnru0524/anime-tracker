import "fake-indexeddb/auto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { restoreBackup, readLibrary } from "./db";
import { readSync } from "./bahamut-db";
import { newRecord, type Anime, type RecordEntry } from "./model";
import { provider } from "./api";
import {
  seriesBaseTitle,
  planConsolidation,
  consolidateLibraryInDb,
  refreshAllCovers,
} from "./library-consolidate";

function makeAnime(overrides: Partial<Anime>): Anime {
  return {
    id: 1,
    title: "Test Anime",
    zh: "測試動畫",
    ja: "テストアニメ",
    aliases: [],
    cover: "",
    summary: "",
    genres: [],
    episodes: 12,
    year: 2023,
    season: "fall",
    start: null,
    end: null,
    airing: "finished",
    format: "TV",
    platforms: [],
    detail: true,
    ...overrides,
  };
}

function makeRecord(
  anime: Anime,
  overrides: Partial<RecordEntry> = {},
): RecordEntry {
  return {
    ...newRecord(anime, "watching"),
    ...overrides,
  };
}

beforeEach(async () => {
  await restoreBackup({
    app: "yoru",
    version: 1,
    exportedAt: new Date().toISOString(),
    records: [],
    settings: { region: "台灣" },
  });
});

describe("seriesBaseTitle", () => {
  it("strips Chinese, English and Roman season/part suffixes while keeping base title", () => {
    expect(seriesBaseTitle("咒術迴戰 第二季")).toBe("咒術迴戰");
    expect(seriesBaseTitle("葬送的芙莉蓮 第2季 [12]")).toBe("葬送的芙莉蓮");
    expect(seriesBaseTitle("進擊的巨人 最終季 Part 2")).toBe("進擊的巨人");
    expect(seriesBaseTitle("Frieren Season 2")).toBe("Frieren");
    expect(seriesBaseTitle("Mob Psycho 100 III")).toBe("Mob Psycho 100");
    expect(seriesBaseTitle("Oshi no Ko 2nd Season")).toBe("Oshi no Ko");
    expect(seriesBaseTitle("86")).toBe("86");
  });
});

describe("library consolidation", () => {
  it("merges duplicate entries of the same season using max progress and episodes without doubling", async () => {
    const jikan = makeRecord(
      makeAnime({
        id: 52991,
        title: "Sousou no Frieren",
        zh: "葬送的芙莉蓮",
        ja: "葬送のフリーレン",
        cover: "https://cdn.example.com/frieren.jpg",
        episodes: 28,
        year: 2023,
      }),
      { progress: 18, rating: 9.5, notes: "好看" },
    );
    const bahamut = makeRecord(
      makeAnime({
        id: 2_000_000_000_123,
        bahamutSeriesId: "123",
        title: "葬送的芙莉蓮",
        zh: "葬送的芙莉蓮",
        ja: "",
        cover: "",
        episodes: 28,
        year: null,
        season: null,
        summary: "由動畫瘋觀看紀錄建立；封面、季度與總集數尚未補充。",
      }),
      {
        progress: 24,
        notes: "巴哈補番",
        customPlatforms: [
          {
            name: "巴哈姆特動畫瘋",
            url: "https://ani.gamer.com.tw/animeVideo.php?sn=456",
            region: "台灣",
            source: "manual",
          },
        ],
      },
    );

    await restoreBackup({
      app: "yoru",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: [jikan, bahamut],
      settings: { region: "台灣" },
    });

    const result = await consolidateLibraryInDb();
    expect(result.mergedGroups).toBe(1);
    expect(result.removedCount).toBe(1);

    const lib = await readLibrary();
    expect(lib).toHaveLength(1);
    expect(lib[0].anime.id).toBe(52991);
    expect(lib[0].anime.episodes).toBe(28);
    expect(lib[0].progress).toBe(24);
    expect(lib[0].rating).toBe(9.5);
    expect(lib[0].notes).toBe("好看\n\n巴哈補番");
    expect(lib[0].anime.cover).toBe("https://cdn.example.com/frieren.jpg");
    expect(lib[0].customPlatforms?.[0].name).toBe("巴哈姆特動畫瘋");

    const sync = await readSync();
    expect(sync.bindings).toContainEqual({
      seriesId: "123",
      animeId: 52991,
      from: 1,
      to: 28,
      offset: 0,
    });
  });

  it("consolidates multiple seasons and season duplicates into a single series entry", async () => {
    const s1 = makeRecord(
      makeAnime({
        id: 40748,
        title: "Jujutsu Kaisen",
        zh: "咒術迴戰",
        ja: "呪術廻戦",
        cover: "https://cdn.example.com/jjk1.jpg",
        episodes: 24,
        year: 2020,
      }),
      { status: "completed", progress: 24, completedAt: "2021-04-01T00:00:00.000Z" },
    );
    const s2 = makeRecord(
      makeAnime({
        id: 51009,
        title: "Jujutsu Kaisen 2nd Season",
        zh: "咒術迴戰 第二季",
        ja: "呪術廻戦 2期",
        cover: "https://cdn.example.com/jjk2.jpg",
        episodes: 23,
        year: 2023,
      }),
      { status: "watching", progress: 10 },
    );
    const s2Bahamut = makeRecord(
      makeAnime({
        id: 2_000_000_000_777,
        bahamutSeriesId: "777",
        title: "咒術迴戰 第二季",
        zh: "咒術迴戰 第二季",
        ja: "",
        cover: "",
        episodes: 23,
        year: null,
        season: null,
      }),
      { status: "watching", progress: 15 },
    );
    const other = makeRecord(
      makeAnime({
        id: 999,
        title: "Unrelated Show",
        zh: "其他作品",
        ja: "別のアニメ",
        episodes: 12,
      }),
      { status: "planned", progress: 0 },
    );

    const plan = planConsolidation([s1, s2, s2Bahamut, other]);
    expect(plan.mergedCount).toBe(1);
    expect(plan.removedCount).toBe(2);

    await restoreBackup({
      app: "yoru",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: [s1, s2, s2Bahamut, other],
      settings: { region: "台灣" },
    });

    const result = await consolidateLibraryInDb();
    expect(result.mergedGroups).toBe(1);
    expect(result.removedCount).toBe(2);

    const lib = await readLibrary();
    expect(lib).toHaveLength(2);
    const jjk = lib.find((r) => r.anime.id === 40748)!;
    expect(jjk.anime.zh).toBe("咒術迴戰");
    expect(jjk.anime.episodes).toBe(47);
    expect(jjk.progress).toBe(39); // 24 (S1) + max(10, 15) (S2)
    expect(jjk.status).toBe("watching");
    expect(jjk.anime.aliases).toContain("咒術迴戰 第二季");

    const sync = await readSync();
    expect(sync.bindings).toContainEqual({
      seriesId: "777",
      animeId: 40748,
      from: 1,
      to: 23,
      offset: 24,
    });
  });

  it("refreshes covers for catalog and Bahamut records without clobbering consolidated multi-season episodes", async () => {
    const consolidated = makeRecord(
      makeAnime({
        id: 40748,
        title: "Jujutsu Kaisen",
        zh: "咒術迴戰",
        cover: "",
        episodes: 47,
      }),
      { progress: 39 },
    );
    const bahamutOnly = makeRecord(
      makeAnime({
        id: 2_000_000_000_555,
        bahamutSeriesId: "555",
        title: "膽大黨",
        zh: "膽大黨",
        ja: "",
        cover: "",
        episodes: null,
        year: null,
        season: null,
      }),
      { progress: 6 },
    );

    await restoreBackup({
      app: "yoru",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: [consolidated, bahamutOnly],
      settings: { region: "台灣" },
    });

    const detailSpy = vi.spyOn(provider, "detail").mockResolvedValue({
      anime: makeAnime({
        id: 40748,
        title: "Jujutsu Kaisen",
        zh: "咒術迴戰",
        cover: "https://cdn.example.com/jjk-fresh.jpg",
        episodes: 24, // Single-season API total must not overwrite consolidated 47
      }),
    });
    const searchSpy = vi.spyOn(provider, "search").mockResolvedValue({
      items: [
        makeAnime({
          id: 57334,
          title: "Dandadan",
          zh: "膽大黨",
          ja: "ダンダダン",
          cover: "https://cdn.example.com/dandadan.jpg",
          episodes: 12,
        }),
      ],
      hasNext: false,
    });

    try {
      const res = await refreshAllCovers(await readLibrary());
      expect(res).toEqual({ updated: 2, failed: 0 });
      const lib = await readLibrary();
      const jjk = lib.find((r) => r.anime.id === 40748)!;
      const ddd = lib.find((r) => r.anime.id === 2_000_000_000_555)!;
      expect(jjk.anime.cover).toBe("https://cdn.example.com/jjk-fresh.jpg");
      expect(jjk.anime.episodes).toBe(47);
      expect(ddd.anime.cover).toBe("https://cdn.example.com/dandadan.jpg");
      expect(ddd.anime.episodes).toBe(12);
    } finally {
      detailSpy.mockRestore();
      searchSpy.mockRestore();
    }
  });
});
