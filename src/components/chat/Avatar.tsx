// Avatars next to messages: the built-in icon, initials, an emoji or a small picture the user
// picked. Pictures are shrunk to 128 px in the app and stored embedded (chats/_library.json, or
// the chat itself for a per-chat avatar), never as a path or a link.
import { useRef, useState } from "react";
import type { ChatAvatar } from "../../lib/api";
import { DEFAULT_AVATAR, textOn } from "../../lib/chatView";
import { Button, Icon, SegmentedControl } from "../ui";

export const AVATAR_COLORS = ["#2f6690", "#3a7d44", "#b5543c", "#7a4ea3", "#a07a1f", "#1f7a7a", "#4b5563", "#c2416b"];
const EMOJI = ["\u{1F916}", "\u{1F9E0}", "\u{1F98A}", "\u{1F431}", "\u{1F680}", "\u{2728}", "\u{1F525}", "\u{1F33F}", "\u{1F600}", "\u{1F9D1}\u{200D}\u{1F4BB}"];
const AVATAR_PX = 128;

export function AvatarView({ avatar, role, size = 28 }: { avatar: ChatAvatar | null | undefined; role: "user" | "assistant"; size?: number }) {
  const a = avatar ?? DEFAULT_AVATAR;
  const style = { width: size, height: size } as React.CSSProperties;
  if (a.kind === "image" && a.image) {
    return <span className={`avatar ${role} custom`} aria-hidden="true" style={style}><img src={a.image} alt="" /></span>;
  }
  if ((a.kind === "initials" || a.kind === "emoji") && a.text.trim()) {
    const custom = a.color ? { ...style, background: a.color, color: textOn(a.color), borderColor: "transparent" } : style;
    return <span className={`avatar ${role} custom ${a.kind}`} aria-hidden="true" style={custom}>{a.text.trim()}</span>;
  }
  return (
    <span className={`avatar ${role}`} aria-hidden="true" style={style}>
      {role === "user" ? <Icon name="user" size={Math.round(size * 0.54)} /> : <Icon name="anvil" size={Math.round(size * 0.6)} />}
    </span>
  );
}

/** Shrink a picked picture to a square PNG data URL (cover crop). */
export async function shrinkImage(file: File, px = AVATAR_PX): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error(`${file.name} is not an image`);
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(`could not read ${file.name}`));
      i.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("could not draw the picture");
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, px, px);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Pick how one side looks. `inherit` adds a "Use the app's" choice (for a per-chat override). */
export function AvatarEditor({ label, role, value, onChange, inherit = false, shrink = shrinkImage }: {
  label: string;
  role: "user" | "assistant";
  value: ChatAvatar;
  onChange: (a: ChatAvatar) => void;
  inherit?: boolean;
  /** Injected in tests (jsdom has no canvas). */
  shrink?: (f: File) => Promise<string>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ChatAvatar>) => onChange({ ...value, ...patch });
  const kind = value.kind;
  return (
    <fieldset className="avatar-editor">
      <legend>{label}</legend>
      <div className="avatar-editor-row">
        <AvatarView avatar={value} role={role} size={44} />
        <SegmentedControl
          label={`${label} style`}
          value={kind}
          onChange={(k) => { setError(null); set({ kind: k, text: k === "emoji" && !EMOJI.includes(value.text) ? EMOJI[role === "user" ? 8 : 0] : k === "initials" && value.kind !== "initials" ? (role === "user" ? "ME" : "AI") : value.text }); }}
          options={[
            { id: "default", label: inherit ? "App's" : "Default" },
            { id: "initials", label: "Initials" },
            { id: "emoji", label: "Emoji" },
            { id: "image", label: "Picture" },
          ]}
        />
      </div>
      {kind === "initials" && (
        <label>Initials
          <input aria-label={`${label} initials`} value={value.text} maxLength={2} onChange={(e) => set({ text: e.target.value.slice(0, 2).toUpperCase() })} placeholder="For example: LA" />
        </label>
      )}
      {kind === "emoji" && (
        <div className="emoji-pick" role="group" aria-label={`${label} emoji`}>
          {EMOJI.map((e) => (
            <button key={e} type="button" className="emoji-choice" aria-pressed={value.text === e} aria-label={`Use ${e}`} onClick={() => set({ text: e })}>{e}</button>
          ))}
        </div>
      )}
      {(kind === "initials" || kind === "emoji") && (
        <div className="swatches" role="group" aria-label={`${label} colour`}>
          <button type="button" className="swatch theme" aria-pressed={value.color === ""} aria-label="Theme colour" onClick={() => set({ color: "" })} />
          {AVATAR_COLORS.map((c) => (
            <button key={c} type="button" className="swatch" style={{ background: c }} aria-pressed={value.color === c} aria-label={`Colour ${c}`} onClick={() => set({ color: c })} />
          ))}
        </div>
      )}
      {kind === "image" && (
        <div className="row">
          <Button icon="image" onClick={() => fileRef.current?.click()}>{value.image ? "Choose another picture" : "Choose a picture"}</Button>
          <span className="small muted">Shrunk to {AVATAR_PX} px and kept in the Anvil folder.</span>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            data-testid={`avatar-file-${role}`}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              shrink(f).then((image) => { setError(null); set({ image }); }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
            }}
          />
        </div>
      )}
      {error && <p className="small error-text">{error}</p>}
    </fieldset>
  );
}
