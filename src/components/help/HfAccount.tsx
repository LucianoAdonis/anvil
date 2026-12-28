import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api, type EndpointKeyEntry } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

/** The stored Hugging Face token (null: signed out), read again with `reload`. */
export function useHfToken() {
  const [token, setToken] = useState<EndpointKeyEntry | null>(null);
  const reload = useCallback(() => api.hfToken().then(setToken).catch(() => undefined), []);
  useEffect(() => { void reload(); }, [reload]);
  return { token, reload };
}

/** Paste an access token. It is checked with Hugging Face, then goes to the OS credential store. */
export function HfSignIn({ onClose, onSignedIn }: { onClose: () => void; onSignedIn: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function signIn() {
    setBusy(true);
    setError(null);
    try {
      await api.hfTokenSet(token);
      onSignedIn();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  // Outside the Settings form this can open from: a form cannot hold another one.
  return createPortal(
    <Modal
      title="Sign in to Hugging Face"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="hf-sign-in" disabled={!token.trim()} loading={busy}>Sign in</Button>
        </>
      }
    >
      <form id="hf-sign-in" className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (token.trim() && !busy) void signIn(); }}>
        <p className="small">
          Create a token with the Read role at <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">huggingface.co/settings/tokens</a>.
          Anvil keeps it in your system's credential store (an owner-only file on Linux) and sends it only to huggingface.co, to download.
        </p>
        <label>Access token
          <input type="password" data-autofocus autoComplete="off" spellCheck={false} placeholder="hf_..." value={token} onChange={(e) => { setToken(e.target.value); setError(null); }} />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
      </form>
    </Modal>,
    document.body,
  );
}

/** Settings, Downloads: signed in or not, and the way to change it. */
export function HfAccount() {
  const { token, reload } = useHfToken();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setError(null);
    try {
      await api.hfTokenClear();
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
  }

  return (
    <div role="group" aria-label="Hugging Face" className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <div>Hugging Face</div>
          <div className="field-hint">{token ? `Signed in with the token ending in ${token.hint.replace(/^\.+/, "")}.` : "Sign in to download gated models, such as Gemma and Llama."}</div>
        </div>
        {token ? <Button onClick={() => void signOut()}>Sign out</Button> : <Button onClick={() => setOpen(true)}>Sign in</Button>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {open && <HfSignIn onClose={() => setOpen(false)} onSignedIn={() => { setOpen(false); void reload(); }} />}
    </div>
  );
}
