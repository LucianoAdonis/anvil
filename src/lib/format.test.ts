import { describe, it, expect } from "vitest";
import { bytes, date, dateTime, errorText, gib, gibFromMib, num } from "./format";

describe("memory units", () => {
  it("shows file sizes, VRAM and RAM in one binary unit, labelled GiB", () => {
    expect(bytes(22_853_663_008)).toBe("21.3 GiB");
    expect(bytes(32 * 1024 ** 3)).toBe("32.0 GiB");
    expect(bytes(128 * 1024 ** 3)).toBe("128 GiB");
    expect(bytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(bytes(1536)).toBe("1.5 KiB");
    expect(bytes(2 * 1024 ** 4)).toBe("2.0 TiB");
    expect(bytes(0)).toBe("0 B");
    expect(bytes(Number.NaN)).toBe("0 B");
  });

  it("converts GPU MiB and bytes to the same GiB numbers", () => {
    expect(gibFromMib(32607)).toBe("31.8");
    expect(gib(32607 * 1024 ** 2)).toBe("31.8");
    expect(gib(137 * 1024 ** 3, 0)).toBe("137");
  });
});

describe("local dates and numbers", () => {
  it("shows a UTC timestamp on the local day, in the locale's format", () => {
    // 01:30 UTC on the 16th is still the 15th at 22:30 in Santiago (UTC-3).
    const iso = "2026-12-16T01:30:00+00:00";
    const local = new Date(iso);
    expect(date(iso, "en-US")).toBe(new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(local));
    expect(dateTime(iso, "es-CL")).toBe(new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeStyle: "short" }).format(local));
  });

  it("keeps a date-only string on its day and leaves junk alone", () => {
    expect(date("2026-12-01", "en-US")).toBe("Dec 1, 2026");
    expect(date("soon", "en-US")).toBe("soon");
    expect(date(null)).toBe("");
  });

  it("groups numbers by locale", () => {
    expect(num(32768, "en-US")).toBe("32,768");
    expect(num(32768, "de-DE")).toBe("32.768");
    expect(num(null)).toBe("n/a");
  });
});

describe("error text", () => {
  it("drops the name Rust gives the kind of error", () => {
    expect(errorText("invalid input: the name is taken")).toBe("the name is taken");
    expect(errorText(new Error("http error: 404"))).toBe("http error: 404");
  });
  it("says what a failed connection means instead of showing the address", () => {
    const net = (url: string, cause = "") => errorText(`http error: error sending request for url (${url})${cause}`);
    expect(net("http://127.0.0.1:8080/v1/chat/completions", ": client error (Connect): tcp connect error: Connection refused (os error 111)")).toBe("Nothing answers at 127.0.0.1:8080. The engine may have stopped.");
    expect(net("http://localhost:8080/v1/models", ": operation timed out")).toBe("The engine at localhost:8080 took too long to answer. It may be busy.");
    expect(net("https://huggingface.co/api/models?search=a", ": client error (Connect): dns error: failed to lookup address information")).toBe("Could not reach huggingface.co (failed to lookup address information). Check your internet connection and try again.");
    expect(net("https://huggingface.co/x")).toBe("Could not reach huggingface.co. Check your internet connection and try again.");
    expect(net("https://huggingface.co/x", ": operation timed out")).toBe("huggingface.co took too long to answer. Try again in a moment.");
    expect(net("http://192.168.1.20:8080/v1/models", ": tcp connect error")).toBe("Could not reach 192.168.1.20:8080. Check that it is on and in the same network.");
    expect(errorText("warm-up request failed: error sending request for url (http://127.0.0.1:8080/v1): connection closed")).toBe("warm-up request failed: Nothing answers at 127.0.0.1:8080. The engine may have stopped.");
  });
  it("says what a server's refusal means", () => {
    const said = (host: string, code: string) => errorText(`http error: https://${host}/repos/a/b/releases/latest returned ${code}`);
    expect(said("api.github.com", "403")).toBe("api.github.com refused the request (403). A company network, a VPN or a filter can cause this.");
    expect(said("huggingface.co", "429 Too Many Requests")).toBe("huggingface.co has had too many requests from this connection (429). Try again in an hour.");
    expect(said("huggingface.co", "404 Not Found")).toBe("huggingface.co does not have this file any more (404).");
    expect(said("huggingface.co", "503 Service Unavailable")).toBe("huggingface.co has a problem right now (503). Try again later.");
    expect(said("huggingface.co", "401 Unauthorized")).toBe("huggingface.co refused the request (401).");
    // An explanation after the code is better than ours.
    const explained = "https://api.github.com/x returned 403: GitHub's hourly limit was reached; try again at 14:05";
    expect(errorText(explained)).toBe(explained);
  });
});
