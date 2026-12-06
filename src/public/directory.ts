// Backendless directory of every Minori user. No AppView / indexer: the relay
// tells us which repos hold an id.career.profile record
// (com.atproto.sync.listReposByCollection), and each profile is then read
// straight from its owner's PDS. Nothing is aggregated server-side and nothing
// is persisted in the browser beyond an in-memory cache.

import { rawCall } from "../atproto";
import { NSID } from "../lexicons";
import { resolveLanguageText } from "../languageText";
import { fetchAvatarUrl } from "./cvModel";
import { fetchDidDocument, pdsFromDidDocument, verifiedHandleFromDidDocument } from "./identity";
import { PublicRepo } from "./publicClient";

export const DIRECTORY_RELAY = "https://relay1.us-east.bsky.network";
const PAGE_LIMIT = 100;
// Safety valve against a relay that keeps returning cursors.
const MAX_PAGES = 200;
export const DIRECTORY_CONCURRENCY = 8;

export interface RelayPage {
  repos?: { did?: unknown }[];
  cursor?: string;
}

export type FetchRelayPage = (cursor: string | undefined) => Promise<RelayPage>;

export interface DirectoryEntry {
  did: string;
  // Verified handle (alsoKnownAs that resolves back to the DID), or null.
  handle: string | null;
  // id.career.profile record value.
  profile: Record<string, any>;
  // app.bsky.actor.profile avatar blob URL on the owner's PDS, if any.
  avatar?: string | null;
}

export type LoadDirectoryEntry = (did: string) => Promise<DirectoryEntry | null>;

export class RelayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RelayError";
  }
}

export const fetchRelayPage: FetchRelayPage = async (cursor) => {
  try {
    return (await rawCall(DIRECTORY_RELAY, "GET", "com.atproto.sync.listReposByCollection", {
      params: { collection: NSID.profile, limit: PAGE_LIMIT, cursor },
    })) as RelayPage;
  } catch (cause) {
    throw new RelayError(cause instanceof Error ? cause.message : String(cause));
  }
};

// Walk every relay page and collect the distinct DIDs, in relay order.
export async function listProfileDids(fetchPage: FetchRelayPage = fetchRelayPage): Promise<string[]> {
  const seen = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await fetchPage(cursor);
    for (const repo of data.repos ?? []) {
      if (typeof repo?.did === "string" && repo.did.startsWith("did:")) seen.add(repo.did);
    }
    const next = data.cursor || undefined;
    if (!next || !data.repos?.length || seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return [...seen];
}

// DID -> DID document -> PDS + verified handle -> id.career.profile/self.
// Any failure (tombstoned DID, unreachable PDS, missing record) yields null.
export const loadDirectoryEntry: LoadDirectoryEntry = async (did) => {
  try {
    const doc = await fetchDidDocument(did);
    const pds = pdsFromDidDocument(doc);
    const repo = new PublicRepo(did, pds);
    const [record, handle, avatar] = await Promise.all([
      repo.getRecord(NSID.profile, "self"),
      verifiedHandleFromDidDocument(did, doc),
      // Same source as the public CV header; never fails (null on error).
      fetchAvatarUrl(repo, pds),
    ]);
    const profile = record?.value;
    if (!profile || typeof profile !== "object") return null;
    return { did, handle, profile, avatar };
  } catch {
    return null;
  }
};

// Run fn over items with at most `limit` in flight; results keep input order.
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.all(workers);
  return results;
}

export interface LoadDirectoryOptions {
  onProgress?: (done: number, total: number) => void;
  fetchPage?: FetchRelayPage;
  loadEntry?: LoadDirectoryEntry;
  concurrency?: number;
}

// Full directory load. Only a relay failure rejects; per-repo failures are
// skipped silently so one broken PDS never hides everyone else.
export async function loadDirectory(options: LoadDirectoryOptions = {}): Promise<DirectoryEntry[]> {
  const { onProgress, fetchPage = fetchRelayPage, loadEntry = loadDirectoryEntry, concurrency = DIRECTORY_CONCURRENCY } = options;
  const dids = await listProfileDids(fetchPage);
  let done = 0;
  onProgress?.(0, dids.length);
  const entries = await mapWithConcurrency(dids, concurrency, async (did) => {
    let entry: DirectoryEntry | null = null;
    try {
      entry = await loadEntry(did);
    } catch {
      entry = null;
    }
    onProgress?.(++done, dids.length);
    return entry;
  });
  return entries.filter((entry): entry is DirectoryEntry => entry !== null);
}

// languageText[] -> the variant for the UI language (exact, then base
// subtag), else the first one. Malformed data renders as "" instead of
// throwing, since these records come from arbitrary third-party PDSes.
export function pickDisplayText(value: unknown, locale: string): string {
  try {
    return resolveLanguageText(value, locale).value;
  } catch {
    return "";
  }
}

export function entryName(entry: DirectoryEntry, locale: string): string {
  return pickDisplayText(entry.profile.displayName, locale) || entry.handle || entry.did;
}

// The CV route accepts a DID in place of a handle, so unverified handles
// still get a working (and honest) link.
export function entryRouteKey(entry: DirectoryEntry): string {
  return entry.handle ?? entry.did;
}

export function sortDirectory(entries: readonly DirectoryEntry[], locale: string): DirectoryEntry[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...entries].sort((a, b) => collator.compare(entryName(a, locale), entryName(b, locale)) || a.did.localeCompare(b.did));
}

function allVariants(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item?.value === "string" ? item.value : "")).filter(Boolean);
}

// Client-side filter over the loaded list: every language variant of the
// names, headline and affiliation, plus handle, DID and ORCID.
export function filterDirectory(entries: readonly DirectoryEntry[], query: string): DirectoryEntry[] {
  const terms = query.trim().toLowerCase().replace(/^@+/, "").split(/\s+/).filter(Boolean);
  if (!terms.length) return [...entries];
  return entries.filter((entry) => {
    const p = entry.profile;
    const haystack = [
      ...allVariants(p.displayName),
      ...allVariants(p.nativeName),
      ...allVariants(p.headline),
      ...allVariants(p.primaryAffiliation?.name),
      entry.handle ?? "",
      entry.did,
      typeof p.orcid === "string" ? p.orcid : "",
    ].join("\n").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

// In-memory only: other people's profiles are never written to localStorage.
let cachedDirectory: DirectoryEntry[] | null = null;

export function getCachedDirectory(): DirectoryEntry[] | null {
  return cachedDirectory;
}

export function setCachedDirectory(entries: DirectoryEntry[] | null): void {
  cachedDirectory = entries;
}
