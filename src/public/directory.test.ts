import { describe, expect, it, vi } from "vitest";
import {
  entryRouteKey,
  filterDirectory,
  listProfileDids,
  loadDirectory,
  mapWithConcurrency,
  pickDisplayText,
  sortDirectory,
  type DirectoryEntry,
  type FetchRelayPage,
} from "./directory";

const entry = (did: string, displayName: unknown, extra: Record<string, unknown> = {}, handle: string | null = null): DirectoryEntry => ({
  did,
  handle,
  profile: { displayName, ...extra },
});

describe("listProfileDids", () => {
  it("follows cursors across pages and de-duplicates DIDs", async () => {
    const pages: Record<string, Awaited<ReturnType<FetchRelayPage>>> = {
      "": { repos: [{ did: "did:plc:a" }, { did: "did:plc:b" }], cursor: "c1" },
      c1: { repos: [{ did: "did:plc:b" }, { did: "did:web:example.com" }], cursor: "c2" },
      c2: { repos: [{ did: "did:plc:c" }, { did: 42 }, {}] },
    };
    const fetchPage = vi.fn(async (cursor?: string) => pages[cursor ?? ""]);
    await expect(listProfileDids(fetchPage)).resolves.toEqual(["did:plc:a", "did:plc:b", "did:web:example.com", "did:plc:c"]);
    expect(fetchPage.mock.calls.map(([c]) => c)).toEqual([undefined, "c1", "c2"]);
  });

  it("stops on an empty page or a repeated cursor", async () => {
    const looping = vi.fn(async () => ({ repos: [{ did: "did:plc:a" }], cursor: "same" }));
    await expect(listProfileDids(looping)).resolves.toEqual(["did:plc:a"]);
    expect(looping).toHaveBeenCalledTimes(2);

    const empty = vi.fn(async () => ({ repos: [], cursor: "more" }));
    await expect(listProfileDids(empty)).resolves.toEqual([]);
    expect(empty).toHaveBeenCalledTimes(1);
  });

  it("propagates relay failures", async () => {
    await expect(listProfileDids(async () => { throw new Error("relay down"); })).rejects.toThrow("relay down");
  });
});

describe("pickDisplayText", () => {
  const names = [
    { language: "en", value: "Takeru Fukushima" },
    { language: "ja", value: "福島 健" },
  ];

  it("prefers the UI language, including a base-subtag match", () => {
    expect(pickDisplayText(names, "ja")).toBe("福島 健");
    expect(pickDisplayText(names, "en")).toBe("Takeru Fukushima");
    expect(pickDisplayText([{ language: "en-GB", value: "Colour" }, { language: "ja", value: "色" }], "en")).toBe("Colour");
  });

  it("falls back to the first variant, and tolerates junk", () => {
    expect(pickDisplayText([{ language: "de", value: "Erste" }, { language: "fr", value: "Deuxième" }], "ja")).toBe("Erste");
    expect(pickDisplayText(undefined, "ja")).toBe("");
    expect(pickDisplayText([{ language: 1 }], "ja")).toBe("");
    expect(pickDisplayText("Legacy", "en")).toBe("Legacy");
  });
});

describe("loadDirectory", () => {
  it("skips repos that fail or have no profile, without failing the list", async () => {
    const fetchPage: FetchRelayPage = async () => ({ repos: ["ok", "gone", "throws", "ok2"].map((d) => ({ did: `did:plc:${d}` })) });
    const loadEntry = vi.fn(async (did: string) => {
      if (did === "did:plc:gone") return null;
      if (did === "did:plc:throws") throw new Error("PDS unreachable");
      return entry(did, [{ language: "en", value: did }]);
    });
    const progress: [number, number][] = [];
    const result = await loadDirectory({ fetchPage, loadEntry, onProgress: (d, t) => progress.push([d, t]) });
    expect(result.map((e) => e.did)).toEqual(["did:plc:ok", "did:plc:ok2"]);
    expect(progress[0]).toEqual([0, 4]);
    expect(progress[progress.length - 1]).toEqual([4, 4]);
  });

  it("rejects only when the relay is unreachable", async () => {
    await expect(loadDirectory({ fetchPage: async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
  });
});

describe("mapWithConcurrency", () => {
  it("keeps order and never exceeds the limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency([5, 1, 4, 2, 3, 0, 6, 7, 8, 9], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 2;
    });
    expect(out).toEqual([10, 2, 8, 4, 6, 0, 12, 14, 16, 18]);
    expect(peak).toBe(3);
  });
});

describe("sortDirectory / filterDirectory / entryRouteKey", () => {
  const list = [
    entry("did:plc:2", [{ language: "en", value: "bob" }], { primaryAffiliation: { name: [{ language: "en", value: "Nagoya University" }] } }, "bob.test"),
    entry("did:plc:1", [{ language: "en", value: "Alice" }, { language: "ja", value: "有栖" }], { headline: [{ language: "en", value: "Physicist" }] }),
    entry("did:plc:3", undefined, {}, "carol.test"),
  ];

  it("sorts by the localized display name, falling back to the handle", () => {
    expect(sortDirectory(list, "en").map((e) => e.did)).toEqual(["did:plc:1", "did:plc:2", "did:plc:3"]);
  });

  it("filters across every language variant, affiliation and handle", () => {
    expect(filterDirectory(list, "有栖").map((e) => e.did)).toEqual(["did:plc:1"]);
    expect(filterDirectory(list, "nagoya").map((e) => e.did)).toEqual(["did:plc:2"]);
    expect(filterDirectory(list, "@carol").map((e) => e.did)).toEqual(["did:plc:3"]);
    expect(filterDirectory(list, "  ")).toHaveLength(3);
  });

  it("links by verified handle, else by DID", () => {
    expect(entryRouteKey(list[0])).toBe("bob.test");
    expect(entryRouteKey(list[1])).toBe("did:plc:1");
  });
});
