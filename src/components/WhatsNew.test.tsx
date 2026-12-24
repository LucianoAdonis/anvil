import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WhatsNewNotice } from "./WhatsNew";
import { SEEN_KEY } from "../lib/releaseNotes";

describe("WhatsNewNotice", () => {
  beforeEach(() => localStorage.clear());

  it("shows the notes once after an update and remembers the dismissal", async () => {
    localStorage.setItem(SEEN_KEY, "0.6.2");
    const { unmount } = render(<WhatsNewNotice version="0.7.0" notes="- **Tuner**: new" />);
    expect(await screen.findByText(/anvil updated to v0.7.0/i)).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "What's new" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Tuner")).not.toBeInTheDocument();
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("Tuner")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(localStorage.getItem(SEEN_KEY)).toBe("0.7.0");
    unmount();
    render(<WhatsNewNotice version="0.7.0" notes="- **Tuner**: new" />);
    expect(screen.queryByText(/anvil updated/i)).not.toBeInTheDocument();
  });

  it("shows for someone who used an older copy before this notice existed", async () => {
    localStorage.setItem("anvil.theme", "dark");
    render(<WhatsNewNotice version="0.7.0" notes="- new" />);
    expect(await screen.findByText(/anvil updated to v0.7.0/i)).toBeInTheDocument();
  });

  it("ignores settings cached by this launch while waiting for the app version", () => {
    const { rerender } = render(<WhatsNewNotice version={null} notes="- new" />);
    localStorage.setItem("anvil.experience", "new");
    localStorage.setItem("anvil.theme", "light");
    rerender(<WhatsNewNotice version="0.8.0" notes="- new" />);
    expect(screen.queryByText(/anvil updated/i)).not.toBeInTheDocument();
    expect(localStorage.getItem(SEEN_KEY)).toBe("0.8.0");
  });

  it("stays quiet on a first start", () => {
    render(<WhatsNewNotice version="0.7.0" notes="- new" />);
    expect(screen.queryByText(/anvil updated/i)).not.toBeInTheDocument();
    expect(localStorage.getItem(SEEN_KEY)).toBe("0.7.0");
  });
});
