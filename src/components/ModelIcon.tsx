import { useId } from "react";

// Unofficial navigation symbols drawn for Anvil. See docs/licensing/model-icons.md.
// Keep the text label beside the icon. Neither filenames nor artwork prove origin.
function Twins() {
  const id = useId();
  return <>
    <defs>
      <linearGradient id={id} x1="0%" y1="100%" x2="100%" y2="0%">
        <stop stopColor="#8171ff" />
        <stop offset="1" stopColor="#16b8eb" />
      </linearGradient>
    </defs>
    <path fill={`url(#${id})`} d="m3 19 8-10 8 10-8 10Z" />
    <path fill="none" stroke="var(--model-ink, #3967d7)" strokeWidth="3" strokeLinejoin="round" d="m15 10 6-7 7 9-7 9-1-1" />
    <path fill="#fff" opacity=".52" d="m11 9-8 10h8Z" />
  </>;
}

// Light tile, dark accent, drawing. Dark tiles use the same accent as the ink.
const marks = {
  qwen: ["#f6f5ff", "#ab98ff", <>
    <path fill="var(--model-ink, #6246db)" fillRule="evenodd" d="m15 3 11 6v12l-4 2.3L28 29h-7l-3.3-3.2L15 27 4 21V9Zm0 5-6.5 3.6v6.9L15 22l6.5-3.5v-7Z" />
    <path fill="#8568f8" d="m4 9 11-6 11 6-4.5 2.6L15 8l-6.5 3.6Z" />
    <path fill="var(--model-ink, #6246db)" d="m14 16 5-.5 6.2 6.7-4.6 1.1Z" />
  </>],
  gemma: ["#f1f9ff", "#74bcff", <>
    <path fill="var(--model-ink, #1264e6)" d="m2 13 7-8h14l7 8-14 15Z" />
    <path fill="#2bb2ff" d="m2 13 7-8h14l7 8Z" />
    <path fill="#91eaff" d="m10 13 6-8 6 8Z" />
    <path fill="#3188fa" d="m10 13 6 15 6-15Z" />
  </>],
  deepseek: ["#f3f8ff", "#679bff", <>
    <path fill="var(--model-ink, #376afb)" d="M2 6q9-1 14 6Q22 5 30 6q-1 9-9 11-3 .8-3 5l-4-1q0-3.2-4-4Q3 15 2 6Z" />
    <path fill="none" stroke="#318ff8" strokeLinecap="round" strokeWidth="3.1" d="M4 25q3-3.2 8-.7t8 0 8 0"/>
  </>],
  llama: ["#f4f9ff", "#57b2ff", <>
    <path fill="var(--model-ink, #0574ed)" d="M10 28v-9H7a4 4 0 0 1-4-4v-2l8-4 1-7 4 5h2l5-5-.6 10L26 28Z" />
    <circle cx="13" cy="12" r="1.8" fill="var(--model-tile, white)" />
    <path fill="#27c8de" d="M10 20.5q7 2.6 14.1-.7l.8 3.5Q17 27 10 24Z" />
  </>],
  mistral: ["#fff9f2", "#ff9c44", <>
    <circle cx="17" cy="10" r="6" fill="#ffb820" />
    <path fill="#ff8126" d="M2 26 10.5 9 20 26Z" />
    <path fill="#f34e1d" d="m10 26 11-16 9 16Z" />
    <path fill="#c83517" d="m21 10 2 16H10Z" />
  </>],
  glm: ["#fafafa", "#edf0fb", <>
    <path fill="var(--model-ink, #242837)" d="M17 3h8l-7.4 10h9.8L7.5 29l6-11H4Z" />
    <path fill="#497aff" d="M5 6h6v2H5Zm-3 4h6v2H2Z" />
  </>],
  "gpt-oss": ["#f1fbf8", "#59d7b4", <>
    <path fill="var(--model-ink, #00816c)" d="M4 13l10.5 5v11L4 24Zm24 0-10.5 5v11L28 24Z" />
    <path fill="#21b98f" d="m3 10 5-3 8 4 8-4 5 3-13 6Z" />
    <path fill="var(--model-ink, #00816c)" d="m16 2 5.5 3L16 8l-5.5-3Z" />
  </>],
  lfm: ["#f8f9fb", "#dce7ff", <>
    <path fill="var(--model-ink, #15233a)" d="M16 2C13 8 5.5 13.5 5.5 19a10.5 10 0 0 0 21 0C26.5 13.5 19 8 16 2Z" />
    <path fill="#248cff" d="M7.2 18q5.8-3.4 11 .2 4 2.3 8.2-.6a10.5 10 0 0 1-20.9 1.6Z" />
  </>],
  inkling: ["#fffaf3", "#eee9e0", <>
    <path fill="var(--model-ink, #29252d)" fillRule="evenodd" d="m4 28 4-16 11-4 5 5-4 11Zm9-10a2.4 2.4 0 1 0 4.8 0 2.4 2.4 0 1 0-4.8 0Z" />
    <path stroke="var(--model-tile, #fffaf3)" strokeWidth="2" d="M4 28 15 18" />
    <path fill="#bd8658" d="m19 5 3.5-3.5 8 8L27 13Z" />
  </>],
  nemotron: ["#f8fcf1", "#ade34e", <g fill="var(--model-ink, #609a11)">
    <path fillRule="evenodd" d="M6 6h20v20H6Zm4 4v12h12V10Z" />
    <path d="M10 2h4v5h-4zm8 0h4v5h-4zM10 25h4v5h-4zm8 0h4v5h-4zM2 10h5v4H2zm0 8h5v4H2zM25 10h5v4h-5zm0 8h5v4h-5z" />
    <circle cx="16" cy="16" r="3.7" />
  </g>],
  phi: ["#f0f7ff", "#87cdff", <g fill="none" strokeLinecap="round" strokeWidth="4">
    <ellipse cx="16" cy="16" rx="11" ry="8" stroke="var(--model-ink, #255cca)" />
    <path d="M19.5 4 12.5 28" stroke="#11afc8" />
  </g>],
  kimi: ["#fafbff", "#f1f3f8", <>
    <path fill="var(--model-ink, #111624)" d="M17 4A12 12 0 1 0 28 18Q14 21 17 4Z" />
    <circle cx="23" cy="10" r="4" fill="#418aff" />
  </>],
  muse: ["#f2f8ff", "#67aaff", <path fill="var(--model-ink, #086cfc)" d="M9 7 26 3v18c0 5.4-10 6.2-10 1.1 0-2.9 3.7-5.3 6.5-4.5V10l-10 2.4v12c0 5-10 5.9-10 .9 0-3 3.5-5.2 6.5-4.4Z" />],
  nanbeige: ["#00535b", "#72f6d1", <g fill="currentColor">
    <path d="M3 15 16 3l13 12h-6l-7-6-7 6Zm4 2h18v10h-6v-5a3 3 0 0 0-6 0v5H7Z" />
  </g>],
  claude: ["#fff6ef", "#fa9066", <g fill="var(--model-ink, #d56535)">
    <path d="M7 21a9 9 0 0 1 18 0ZM4 24h24v3H4Z" />
    <path fill="none" stroke="var(--model-ink, #d56535)" strokeWidth="3" strokeLinecap="round" d="M16 4v4m-10 0 2.5 3m17.5-3-2.5 3M2.5 15.5l2.6 1m24.4-1-2.6 1" />
  </g>],
  gpt: ["#fafafa", "#eceef6", <>
    <path fill="var(--model-ink, #17171a)" d="M9 5h14q6 0 6 6v8q0 6-6 6h-8l-7 4v-4.1Q3 24 3 19v-8q0-6 6-6Z" />
    <path fill="var(--model-tile, white)" d="m10 10 6 5-6 5-2-2.3 3.3-2.7L8 12.3ZM17 17h7v3h-7Z" />
  </>],
  gemini: ["#f8faff", "#88bbff", <Twins />],
  grok: ["#fafafa", "#e4e8f1", <g transform="rotate(-31 16 16)">
    <circle cx="16" cy="16" r="10.5" fill="var(--model-ink, #1f2131)" />
    <ellipse cx="16" cy="16" rx="15" ry="4.7" stroke="#8889c9" strokeWidth="2.7" fill="none" />
    <path fill="var(--model-ink, #1f2131)" d="M5.5 16a10.5 10.5 0 0 1 21 0Z" />
  </g>],
  unknown: ["#e9edf3", "#acb5c4", <path fill="none" stroke="var(--model-ink, #596477)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m6 11 10-5 10 5-10 5Zm0 5 10 5 10-5M6 21l10 5 10-5" />],
} as const;

type Family = keyof typeof marks;
const mistralVariants = new Set(["ministral", "devstral", "magistral", "mixtral", "codestral"]);

// Prefer the first family in a compound name (e.g. DeepSeek-R1-Distill-Qwen).
// A vendor or parent directory alone is not a reliable indication of a model.
function identify(value?: string | null): Family | undefined {
  if (!value) return;
  const base = value.split(/[\\/]/).pop()!.toLowerCase().replace(/gpt[-_ ]?oss/g, "gptoss");
  for (const token of base.split(/[^a-z]+/)) {
    if (token === "gptoss") return "gpt-oss";
    if (mistralVariants.has(token)) return "mistral";
    if (Object.prototype.hasOwnProperty.call(marks, token) && token !== "unknown") return token as Family;
  }
}

/** A decorative, local mark next to the visible model name. */
export default function ModelIcon({ name, family, repo, size = 32 }: {
  name: string; family?: string; repo?: string | null; size?: number;
}) {
  const key = identify(family) ?? identify(name) ?? identify(repo) ?? "unknown";
  const [tile, accent, glyph] = marks[key];
  return (
    <svg className="model-icon" data-family={key} color={accent} aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 32 32">
      <rect x=".5" y=".5" width="31" height="31" rx="5" fill={tile} stroke="#182541" strokeOpacity=".12" />
      {/* The 20 px score rows need less padding to preserve the small openings. */}
      <g transform={size <= 20 ? "translate(1 1) scale(.9375)" : "translate(2 2) scale(.875)"}>{glyph}</g>
    </svg>
  );
}
