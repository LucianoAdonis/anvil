// A picture is waiting and the model takes none. Most models can read pictures once a second
// file, the vision file, is beside them, so instead of a dead end Chat offers to fetch it and
// load the model again. The state lives here, in Chat, and not in the notice: while the model
// loads again the engine says nothing about it, and the notice has to stay.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, chatApi, type VisionFile } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { t } from "../../lib/i18n";
import { downloadLine, useDownloads } from "../help/firstSteps";
import { Button, Notice } from "../ui";
import { waitForStart } from "./StartEngine";

interface Target { baseUrl: string; model: string; file: VisionFile }

export function useVisionFile({ wanted, baseUrl, model, busy, seen }: {
  /** A picture is attached and the engine says this model takes none. */
  wanted: boolean;
  baseUrl: string;
  model: string;
  /** A reply is being written: the model is not stopped under it. */
  busy: boolean;
  /** Look for the server again; whether Chat sees it there. */
  seen: (baseUrl: string) => Promise<boolean>;
}): { notice: ReactNode; loading: boolean } {
  const downloads = useDownloads();
  const [target, setTarget] = useState<Target | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The download asked for here, so its end loads the model again.
  const [asked, setAsked] = useState<{ id: string; target: Target } | null>(null);
  // Loaded again with the file and still no pictures: do not offer the same thing twice.
  const [tried, setTried] = useState<string | null>(null);
  const seenRef = useRef(seen);
  seenRef.current = seen;

  const want = target?.file.download;
  const item = want ? downloads.find((i) => i.repo === want.repo && i.path === want.path && ["running", "queued", "paused"].includes(i.state)) : undefined;
  const mine = asked ? downloads.find((i) => i.id === asked.id) : undefined;
  const arrived = mine?.state === "done";

  useEffect(() => {
    if (!wanted || loading) return;
    let gone = false;
    chatApi.visionFile(baseUrl, model).then((file) => { if (!gone) setTarget(file && { baseUrl, model, file }); }).catch(() => { if (!gone) setTarget(null); });
    return () => { gone = true; };
  }, [wanted, loading, baseUrl, model, item?.id]);

  async function reload(on: Target) {
    setLoading(true);
    setError(null);
    try {
      const started = await chatApi.modelReload(on.baseUrl, on.model);
      const problem = await waitForStart(started, on.file.model, on.file.model.split(/[\\/]/).pop() ?? on.file.model, () => seenRef.current(started.base_url));
      if (problem) setError(problem);
      else setTried(on.file.model);
    } catch (e) {
      setError(errorText(e));
      await seenRef.current(on.baseUrl).catch(() => false);
    } finally {
      setLoading(false);
    }
  }

  async function add(on: Target) {
    if (!on.file.download) return reload(on);
    setError(null);
    // The queue can speak before the call that filled it answers.
    setAsked({ id: "", target: on });
    const { repo, path, bytes: size } = on.file.download;
    try {
      const job = await api.downloadEnqueue({ repo, path, sha256: null, size });
      setAsked({ id: job.id, target: on });
    } catch (e) {
      setAsked(null);
      // It got there another way since the offer was made.
      if (/already in the library$/i.test(errorText(e))) return reload(on);
      setError(errorText(e));
    }
  }

  useEffect(() => {
    if (!asked || loading) return;
    if (mine?.state === "failed") { setAsked(null); setError(mine.error || t("The download failed.")); }
    else if (mine?.state === "cancelled") setAsked(null);
    else if (arrived && !busy) { setAsked(null); void reload(asked.target); }
  }, [asked, mine, arrived, busy, loading]);

  const failure = error && <p role="alert" className="small">{error}</p>;
  if (loading) return { loading, notice: <Notice tone="info">{t("Loading the model again with its vision file. This can take a minute.")}</Notice> };
  if (!wanted || !target || target.model !== model || target.baseUrl !== baseUrl || tried === target.file.model) {
    return { loading, notice: failure ? <Notice tone="warn">{failure}</Notice> : null };
  }
  const { download } = target.file;
  const name = model.split(/[\\/]/).pop() ?? model;
  return {
    loading,
    notice: (
      <Notice tone="info">
        {item ? (
          <>{downloadLine(item)}. {asked ? t("The model loads again when it is done.") : t("Then load the model again here.")}</>
        ) : (
          <>
            {download
              ? t("{model} can read pictures, but it needs one more file. Anvil downloads it from Hugging Face and loads the model again; the model then uses about {size} more memory.", { model: name, size: bytes(download.bytes) })
              : t("{model} can read pictures: the file it needs is here, but the model was loaded without it.", { model: name })}{" "}
            <Button size="sm" icon={download ? "download" : "refresh"} disabled={busy} onClick={() => void add(target)}>
              {download ? t("Add it ({size})", { size: bytes(download.bytes) }) : t("Load the model again")}
            </Button>
          </>
        )}
        {failure}
      </Notice>
    ),
  };
}
