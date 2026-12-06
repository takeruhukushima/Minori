import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cvHref } from "../hashRoute";
import { LocaleSwitcher, useI18n } from "../i18n";
import { normalizeHandle } from "../public/identity";
import {
  entryName,
  entryRouteKey,
  filterDirectory,
  getCachedDirectory,
  loadDirectory,
  pickDisplayText,
  setCachedDirectory,
  sortDirectory,
  type DirectoryEntry,
} from "../public/directory";
import { EXTERNAL_LINK_REL, orcidUrl, safeUrl } from "../public/sanitize";

type LoadState =
  | { kind: "loading"; done: number; total: number | null }
  | { kind: "ready" }
  | { kind: "error"; message: string };

export function Discover() {
  const { locale, text } = useI18n();
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<DirectoryEntry[]>(() => getCachedDirectory() ?? []);
  const [state, setState] = useState<LoadState>(() =>
    getCachedDirectory() ? { kind: "ready" } : { kind: "loading", done: 0, total: null },
  );
  // Ignores results from a superseded load (reload pressed, or unmounted).
  const loadId = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadId.current;
    setState({ kind: "loading", done: 0, total: null });
    try {
      const result = await loadDirectory({
        onProgress: (done, total) => {
          if (loadId.current === id) setState({ kind: "loading", done, total });
        },
      });
      setCachedDirectory(result);
      if (loadId.current !== id) return;
      setEntries(result);
      setState({ kind: "ready" });
    } catch (cause) {
      if (loadId.current !== id) return;
      setState({ kind: "error", message: cause instanceof Error ? cause.message : String(cause) });
    }
  }, []);

  useEffect(() => {
    if (!getCachedDirectory()) void load();
    return () => {
      loadId.current++;
    };
  }, [load]);

  const visible = useMemo(() => sortDirectory(filterDirectory(entries, query), locale), [entries, query, locale]);

  function openExactHandle() {
    const handle = normalizeHandle(query);
    if (handle) location.href = cvHref(handle);
  }

  const loading = state.kind === "loading";

  return (
    <div className="app discover-page">
      <div className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL || "/"}>
          <span className="brand-mark" aria-hidden="true">M</span><span>Minori</span>
        </a>
        <LocaleSwitcher />
      </div>

      <header className="discover-header">
        <span className="section-label">{text("公開CV", "PUBLIC CVS")}</span>
        <h1>{text("研究者を探す", "Find researchers")}</h1>
        <p>{text(
          "Minori で公開CVを持つ研究者の一覧です。名前・所属・ハンドルで絞り込めます。",
          "Researchers with a public CV on Minori. Filter by name, affiliation or handle.",
        )}</p>
      </header>

      <form className="panel discover-search" onSubmit={(event) => event.preventDefault()}>
        <label className="field">
          <span>{text("名前・所属・ハンドルで絞り込み", "Filter by name, affiliation or handle")}</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="takerufukushima.bsky.social"
            autoFocus
          />
        </label>
        <div className="toolbar">
          <button className="btn ghost" type="button" disabled={!query.trim()} onClick={openExactHandle}>
            {text("このハンドルを直接開く", "Open exact handle")}
          </button>
          <button className="btn ghost" type="button" disabled={loading} onClick={() => void load()}>
            {loading ? text("読み込み中…", "Loading...") : text("再読み込み", "Reload")}
          </button>
        </div>
      </form>

      <section aria-labelledby="discover-results-title" aria-busy={loading}>
        <h2 id="discover-results-title">
          {text("研究者一覧", "Researchers")}{" "}
          {state.kind === "ready" && (
            <span className="tag">{query.trim() ? `${visible.length} / ${entries.length}` : entries.length}</span>
          )}
        </h2>

        {state.kind === "loading" && (
          <>
            <p className="directory-progress" role="status">
              {state.total === null
                ? text("relay から一覧を取得中…", "Fetching the list from the relay...")
                : text(`${state.done} / ${state.total} 件読み込み`, `Loaded ${state.done} / ${state.total}`)}
            </p>
            <div className="discover-results" aria-hidden="true">
              {Array.from({ length: Math.min(6, Math.max(3, (state.total ?? 3) - state.done)) }, (_, i) => (
                <div className="discover-user directory-skeleton" key={i}>
                  <span className="discover-avatar" />
                  <span className="discover-user-copy">
                    <span className="skeleton-line" />
                    <span className="skeleton-line short" />
                  </span>
                </div>
              ))}
            </div>
          </>
        )}

        {state.kind === "error" && (
          <div className="msg err" role="alert">
            {text(
              "relay に接続できず、一覧を取得できませんでした。ハンドルが分かる場合は直接開けます。",
              "Could not reach the relay, so the list could not be loaded. If you know the handle, you can open it directly.",
            )}
            <br />
            <small>{state.message}</small>
          </div>
        )}

        {state.kind === "ready" && entries.length === 0 && (
          <div className="panel empty">{text("公開CVを持つユーザーはまだいません。", "No users have a public CV yet.")}</div>
        )}
        {state.kind === "ready" && entries.length > 0 && visible.length === 0 && (
          <div className="panel empty">{text(
            "条件に一致する研究者はいません。ハンドルが分かる場合は直接開けます。",
            "No researchers match. If you know the handle, you can open it directly.",
          )}</div>
        )}

        {state.kind === "ready" && visible.length > 0 && (
          <div className="discover-results">
            {visible.map((entry) => <DirectoryCard entry={entry} locale={locale} key={entry.did} />)}
          </div>
        )}
      </section>

      <p className="center-note">{text(
        "一覧は relay（listReposByCollection）で id.career.profile を持つアカウントを列挙し、各PDSから直接読み込んでいます。relay が把握していないPDSの利用者は表示されないことがあります。",
        "The list enumerates accounts holding id.career.profile via the relay (listReposByCollection) and reads each profile directly from its PDS. Users on PDSes the relay does not crawl may be missing.",
      )}</p>
    </div>
  );
}

function DirectoryCard({ entry, locale }: { entry: DirectoryEntry; locale: string }) {
  const { text } = useI18n();
  const p = entry.profile;
  const name = entryName(entry, locale);
  const nativeName = pickDisplayText(p.nativeName, locale);
  const headline = pickDisplayText(p.headline, locale);
  const affiliation = pickDisplayText(p.primaryAffiliation?.name, locale);
  const orcid = orcidUrl(p.orcid);
  const avatar = safeUrl(entry.avatar);
  const [avatarFailed, setAvatarFailed] = useState(false);
  return (
    <article className="discover-user directory-card">
      {avatar && !avatarFailed
        ? <img src={avatar} alt="" loading="lazy" onError={() => setAvatarFailed(true)} />
        : <span className="discover-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>}
      <span className="discover-user-copy">
        <a className="directory-card-link" href={cvHref(entryRouteKey(entry))}>
          <strong>{name}</strong>
          {nativeName && nativeName !== name && <span className="directory-native"> {nativeName}</span>}
        </a>
        <small>{entry.handle ? `@${entry.handle}` : text("ハンドル未検証", "Unverified handle")}</small>
        {headline && <span className="directory-line">{headline}</span>}
        {affiliation && <span className="directory-line muted">{affiliation}</span>}
        {orcid && (
          <a className="directory-orcid" href={orcid} target="_blank" rel={EXTERNAL_LINK_REL}>
            ORCID {orcid.replace("https://orcid.org/", "")}
          </a>
        )}
      </span>
    </article>
  );
}
