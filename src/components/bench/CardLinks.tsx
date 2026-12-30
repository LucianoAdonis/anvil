// The part of "Make a card" that puts a card online: a short link that previews in chats, and
// the code to show the card on another page. Separate from the long link on purpose, because
// this one stores the card on the community server until its maker deletes it.
import { useEffect, useState } from "react";
import { api, chatApi, type CardLink } from "../../lib/api";
import { embedCode, markdownCode } from "../../lib/card";
import { date, errorText } from "../../lib/format";
import { Button, Notice } from "../ui";
import { t } from "../../lib/i18n";

export default function CardLinks({ card, title, links, onLinks }: { card: string; title: string; links: CardLink[]; onLinks: (links: CardLink[]) => void }) {
  const [can, setCan] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([api.shareInfo(), api.cardLinks()])
      .then(([info, made]) => {
        if (!alive) return;
        setCan(info.available);
        onLinks(made);
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [onLinks]);

  if (!can) return error ? <Notice tone="error">{error}</Notice> : null;

  const current = links.find((l) => l.card === card);
  const work = async (what: string, run: () => Promise<unknown>) => {
    setError(null);
    setCopied(null);
    setBusy(what);
    try {
      await run();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
  };
  const make = () => work("make", async () => {
    const link = await api.cardLinkMake(card, title);
    onLinks([link, ...links.filter((l) => l.url !== link.url)]);
  });
  const remove = (link: CardLink) => work(link.url, async () => {
    await api.cardLinkDelete(link.url);
    onLinks(links.filter((l) => l.url !== link.url));
  });
  const copy = (name: string, text: string) => work("copy", async () => {
    await navigator.clipboard.writeText(text);
    setCopied(name);
  });

  return (
    <section className="card-links" aria-label={t("Short link")}>
      {current ? (
        <>
          <div className="card-link-row">
            <a className="truncate" href={current.url} onClick={(e) => { e.preventDefault(); void chatApi.openLink(current.url); }}>{current.url.replace("https://", "")}</a>
            <Button size="sm" variant="ghost" loading={busy === current.url} onClick={() => void remove(current)}>{t("Delete")}</Button>
          </div>
          <div className="row card-link-copies">
            <Button size="sm" icon="copy" onClick={() => void copy(t("Short link"), current.url)}>{t("Short link")}</Button>
            <Button size="sm" icon="copy" onClick={() => void copy(t("Embed code"), embedCode(current.url, title))}>{t("Embed code")}</Button>
            <Button size="sm" icon="copy" onClick={() => void copy("Markdown", markdownCode(current.url, title))}>{t("Markdown picture")}</Button>
          </div>
        </>
      ) : (
        <div className="card-link-row">
          <p className="small muted">{t("A short link shows the speeds in chat previews and can be embedded in a page. It stores what this card shows on Anvil's community server, public to anyone with the link, until you delete it.")}</p>
          <Button size="sm" icon="link" loading={busy === "make"} onClick={() => void make()}>{t("Get a short link")}</Button>
        </div>
      )}
      <div role="status">{copied && <span className="small">{t("{copied} copied.", { copied })}</span>}</div>
      {error && <Notice tone="error">{error}</Notice>}
      {links.some((l) => l !== current) && (
        <details>
          <summary className="small">{t("Other cards you put online ({n})", { n: links.filter((l) => l !== current).length })}</summary>
          <ul>
            {links.filter((l) => l !== current).map((l) => (
              <li key={l.url} className="card-link-row">
                <span className="truncate small">{l.title}, {date(l.made_at)}</span>
                <span className="row">
                  <Button size="sm" variant="ghost" aria-label={t("Copy the link of {title}", { title: l.title })} onClick={() => void copy(t("Short link"), l.url)}>{t("Copy")}</Button>
                  <Button size="sm" variant="ghost" aria-label={t("Delete {title}", { title: l.title })} loading={busy === l.url} onClick={() => void remove(l)}>{t("Delete")}</Button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
