import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  matchTaiwanPlatforms,
  platformDatasetSchema,
  taiwanPlatformSearchLinks,
} from "./taiwan-platforms";
import { type Anime } from "./model";
const anime = { id: 99, ja: "作品", year: 2025 } as Anime;
const meta = {
  title: "平台",
  type: "onair",
  urlTemplate: "https://example.com/{{id}}",
  regions: ["TW"],
};
const data = {
  siteMeta: {
    tw: meta,
    hk: { ...meta, regions: ["HK"] },
    unknown: { ...meta, regions: undefined },
  },
  items: [
    {
      title: "作品",
      begin: "2025-04-01",
      sites: [
        { site: "mal", id: "99" },
        { site: "tw", id: "1" },
        { site: "hk", id: "2" },
        { site: "unknown", id: "3" },
      ],
    },
  ],
};
describe("Taiwan platform matching", () => {
  it("accepts historical entries with a URL but no site ID", () => {
    const parsed = platformDatasetSchema.parse({
      ...data,
      items: [
        {
          ...data.items[0],
          sites: [
            { site: "mal", id: "99" },
            { site: "tw", url: "https://example.com/watch" },
          ],
        },
      ],
    });
    expect(matchTaiwanPlatforms(anime, parsed)[0].url).toBe(
      "https://example.com/watch",
    );
  });
  it("uses source IDs and includes only explicitly Taiwan offers", () => {
    expect(matchTaiwanPlatforms({ ...anime, ja: "不同翻譯" }, data)).toEqual([
      {
        name: "平台",
        url: "https://example.com/1",
        region: "台灣",
        source: "api",
      },
    ]);
  });
  it("respects per-title territory overrides and rejects unsafe URLs", () => {
    const override = {
      ...data,
      items: [
        {
          ...data.items[0],
          sites: [
            { site: "mal", id: "99" },
            { site: "tw", id: "1", regions: ["HK"] },
            { site: "tw", id: "2", url: "javascript:alert(1)" },
          ],
        },
      ],
    };
    expect(matchTaiwanPlatforms(anime, override)).toEqual([]);
  });
  it("rejects ambiguous title matches and wrong years", () => {
    expect(
      matchTaiwanPlatforms({ ...anime, id: 98, year: 2024 }, data),
    ).toEqual([]);
    expect(
      matchTaiwanPlatforms(
        { ...anime, id: 98 },
        { ...data, items: [...data.items, ...data.items] },
      ),
    ).toEqual([]);
  });
  it("matches Bahamut Chinese-titled records via titleTranslate and builds Taiwan search links", () => {
    const withTranslate = {
      ...data,
      items: [
        {
          title: "葬送のフリーレン",
          titleTranslate: { "zh-Hant": ["葬送的芙莉蓮"] },
          begin: "2023-09-29",
          sites: [{ site: "tw", id: "88" }],
        },
      ],
    };
    const bahaAnime = {
      id: 2_000_000_113_366,
      bahamutSeriesId: "113366",
      title: "葬送的芙莉蓮",
      zh: "葬送的芙莉蓮",
      ja: "",
      year: 2023,
    } as Anime;
    expect(matchTaiwanPlatforms(bahaAnime, withTranslate)).toEqual([
      {
        name: "平台",
        url: "https://example.com/88",
        region: "台灣",
        source: "api",
      },
    ]);
    const links = taiwanPlatformSearchLinks(bahaAnime);
    expect(links.length).toBeGreaterThanOrEqual(8);
    expect(links[0].url).toContain("ani.gamer.com.tw/search.php?keyword=");
    expect(links.some((l) => l.name === "Netflix")).toBe(true);
  });
});
