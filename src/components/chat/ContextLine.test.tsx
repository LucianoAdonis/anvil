import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ContextLine } from "./MessageView";
import type { ChatStats } from "../../lib/api";

const base: ChatStats = { ttft_s: 0.4, seconds: 2, completion_tokens: 50, tokens_per_s: 30, finish_reason: "stop" };

describe("Context line under a reply", () => {
  it("shows the engine's prompt and cache counts and what filled the context", () => {
    render(<ContextLine stats={{ ...base, prompt_tokens: 4100, cached_tokens: 3900, prompt_seconds: 0.21, context: { system: 300, memories: 50, history: 3500, newest: 250, dropped: 2, tools: 0 } }} />);
    expect(screen.getByText(/Prompt 4,100 tokens, 3,900 from cache \(95%\)/)).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "What filled the context" });
    expect(list).toHaveTextContent("System prompt");
    expect(list).toHaveTextContent("Earlier messages");
    expect(list).toHaveTextContent("2 older messages");
    expect(list).not.toHaveTextContent("Tool descriptions");
    expect(screen.queryByText(/read again/)).toBeNull();
  });

  it("says when most of a long prompt was read again", () => {
    render(<ContextLine stats={{ ...base, prompt_tokens: 4000, cached_tokens: 100, context: { system: 0, memories: 0, history: 3700, newest: 300, dropped: 0 } }} />);
    expect(screen.getByText(/Most of the prompt was read again/)).toBeInTheDocument();
  });

  it("falls back to Anvil's estimate, and shows nothing for old replies", () => {
    const { container, rerender } = render(<ContextLine stats={{ ...base, context: { system: 10, memories: 0, history: 0, newest: 20, dropped: 0, tools: 900 } }} />);
    expect(screen.getByText("Prompt about 930 tokens")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "What filled the context" })).toHaveTextContent("Tool descriptions");
    rerender(<ContextLine stats={base} />);
    expect(container).toBeEmptyDOMElement();
  });
});
