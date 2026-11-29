import { describe, expect, it } from "vitest";
import {
  parseThemeString,
  parseAnimeThemes,
  extractYoutubeId,
} from "./themes";

describe("OP/ED theme parser", () => {
  it("parses numbered OP/ED strings with artist and episode ranges", () => {
    const op1 = parseThemeString(
      '1: "勇者 (Yuusha)" by YOASOBI (eps 1-16)',
      "OP",
      1,
      "葬送的芙莉蓮",
    );
    expect(op1).toMatchObject({
      kind: "OP",
      index: 1,
      title: "勇者 (Yuusha)",
      artist: "YOASOBI",
      episodes: "1-16",
    });
    expect(op1.youtubeUrl).toContain("youtube.com/results?search_query=");
    expect(op1.spotifyUrl).toContain("open.spotify.com/search/");

    const op2 = parseThemeString(
      '2: "晴る (Haru)" by Yorushika (eps 17-28)',
      "OP",
      2,
      "葬送的芙莉蓮",
    );
    expect(op2).toMatchObject({
      kind: "OP",
      index: 2,
      title: "晴る (Haru)",
      artist: "Yorushika",
      episodes: "17-28",
    });
  });

  it("handles multiple OP/EDs in a single season", () => {
    const parsed = parseAnimeThemes(
      {
        openings: [
          '1: "Song A" by Artist A (eps 1-12)',
          '2: "Song B" by Artist B (eps 13-24)',
        ],
        endings: ['"Ending One" by Singer C (ep 1)'],
      },
      "Test Anime",
    );
    expect(parsed.openings).toHaveLength(2);
    expect(parsed.endings).toHaveLength(1);
    expect(parsed.endings[0].index).toBe(1);
    expect(parsed.endings[0].episodes).toBe("1");
  });

  it("extracts YouTube IDs from watch, short, and embed URLs", () => {
    expect(
      extractYoutubeId("https://www.youtube.com/watch?v=Iftf_9t782s"),
    ).toBe("Iftf_9t782s");
    expect(extractYoutubeId("https://youtu.be/Iftf_9t782s")).toBe(
      "Iftf_9t782s",
    );
    expect(
      extractYoutubeId("https://www.youtube.com/embed/Iftf_9t782s?enablejsapi=1"),
    ).toBe("Iftf_9t782s");
    expect(extractYoutubeId("not-a-url")).toBeUndefined();
  });
});
