import { afterEach, describe, expect, it } from "vitest";
import { CHAT_JOBS, jobOf, needsText, titleText, withJob } from "./chatJobs";
import { t } from "./i18n";

const job = (id: string) => CHAT_JOBS.find((j) => j.id === id)!;

describe("everyday jobs", () => {
  afterEach(() => localStorage.clear());

  it("put their instructions before the text and the cursor where the person writes", () => {
    for (const j of CHAT_JOBS) {
      const { text, caret } = withJob(j, "");
      expect(text.startsWith(t(j.prompt))).toBe(true);
      expect(needsText(text), j.id).toBe(j);
      expect(needsText(text + "Some text"), j.id).toBeUndefined();
      if (j.id !== "reply") expect(caret).toBe(text.length);
    }
    const reply = withJob(job("reply"), "");
    expect(reply.text.slice(0, reply.caret).endsWith("What I want to say: ")).toBe(true);
  });

  it("keep what was already written, and swap one job for another", () => {
    const first = withJob(job("writing"), "me and laura has finish");
    expect(first.text.endsWith("\n\nme and laura has finish")).toBe(true);
    const second = withJob(job("translate"), first.text);
    expect(second.text).toBe(`${job("translate").prompt}\n\nme and laura has finish`);
    expect(withJob(job("translate"), withJob(job("reply"), "").text).text).toBe(withJob(job("translate"), "").text);
  });

  it("know a reply whose middle was filled in, and name the chat after the person's text", () => {
    const { text, caret } = withJob(job("reply"), "Can you come on Friday?");
    const filled = `${text.slice(0, caret)}yes, at ten${text.slice(caret)}`;
    expect(jobOf(filled)).toBe(job("reply"));
    expect(needsText(filled)).toBeUndefined();
    expect(titleText(filled)).toBe("Answer a message: yes, at ten");
    expect(withJob(job("writing"), filled).text.endsWith("\n\nyes, at ten\n\nCan you come on Friday?")).toBe(true);
    expect(titleText(withJob(job("summarize"), "").text, "notice.pdf")).toBe("Summarize a document: notice.pdf");
    expect(titleText("Hello", "a.pdf")).toBe("Hello");
    expect(titleText("", "a.pdf")).toBe("a.pdf");
  });
});
