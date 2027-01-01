import { describe, expect, it } from "vitest";
import { answersOf, keptAnswers, MAX_ANSWERS, showAnswer } from "./answers";
import type { StoredMessage } from "./api";

const reply = (content: string, at: number, more: Partial<StoredMessage> = {}): StoredMessage =>
  ({ id: `m${at}`, role: "assistant", content, reasoning: "", attachments: [], model: "a", stats: null, error: null, created_at: `2027-01-01T00:00:0${at}.000Z`, ...more });

describe("answers", () => {
  it("keeps what a new reply replaces, and shows any of them in the order they were written", () => {
    const first = reply("one", 1, { suggestions: ["Go on"] });
    const second = reply("two", 2, { model: "b", versions: keptAnswers(first) });
    const third = reply("three", 3, { versions: keptAnswers(second) });
    expect(answersOf(third).answers.map((a) => a.content)).toEqual(["one", "two", "three"]);
    expect(answersOf(third).shown).toBe(2);
    const back = showAnswer(third, 0);
    expect(back).toMatchObject({ id: "m3", content: "one", suggestions: ["Go on"] });
    expect(answersOf(back)).toMatchObject({ shown: 0 });
    expect(answersOf(showAnswer(back, 1)).answers.map((a) => a.content)).toEqual(["one", "two", "three"]);
    expect(showAnswer(showAnswer(back, 1), 2)).not.toHaveProperty("suggestions");
    expect(showAnswer(third, 2)).toBe(third);
    expect(showAnswer(third, 9)).toBe(third);
  });

  it("does not keep empty answers, a user's message or too many", () => {
    expect(keptAnswers(undefined)).toEqual([]);
    expect(keptAnswers(reply("hi", 1, { role: "user" }))).toEqual([]);
    expect(keptAnswers(reply("", 1, { error: "the engine went away" }))).toEqual([]);
    expect(showAnswer(reply("", 2, { versions: keptAnswers(reply("one", 1)) }), 0).versions).toEqual([]);
    let m = reply("0", 0);
    for (let i = 1; i < 10; i++) m = reply(String(i), i, { versions: keptAnswers(m) });
    expect(answersOf(m).answers).toHaveLength(MAX_ANSWERS);
    expect(answersOf(m).answers[0].content).toBe("2");
  });
});
