import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { ErrorBoundary, errorDetails } from "./ErrorBoundary";

function Boom({ when }: { when: boolean }): React.JSX.Element {
  if (when) throw new Error("bad engine payload");
  return <p>Page content</p>;
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows a fallback for the page that threw, logs it, and leaves its neighbours alone", async () => {
    render(
      <div>
        <nav>Sidebar</nav>
        <ErrorBoundary area="the Engines page"><Boom when /></ErrorBoundary>
        <ErrorBoundary area="Chat"><p>Chat draft</p></ErrorBoundary>
      </div>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The Engines page hit an error");
    expect(screen.getByRole("alert")).toHaveTextContent("bad engine payload");
    expect(screen.getByText("Sidebar")).toBeInTheDocument();
    expect(screen.getByText("Chat draft")).toBeInTheDocument();
    await waitFor(() => expect(api.logFrontend).toHaveBeenCalledWith("error", expect.stringContaining("bad engine payload")));
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy details" })).toBeInTheDocument();
  });

  it("tries again", async () => {
    let fail = true;
    function Flaky() { return <Boom when={fail} />; }
    render(<ErrorBoundary area="Home"><Flaky /></ErrorBoundary>);
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Page content")).toBeInTheDocument();
  });

  it("puts the message and stack in the copied details", () => {
    const e = new Error("x");
    expect(errorDetails("Chat", e, "\n  at Chat")).toMatch(/Anvil: Chat hit an error\nError: x/);
  });
});
