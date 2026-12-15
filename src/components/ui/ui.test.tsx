import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  Icon,
  ICON_NAMES,
  Menu,
  Modal,
  ProgressBar,
  SegmentedControl,
  Select,
  Stat,
  Toggle,
  ToastProvider,
  useToast,
} from ".";

describe("UI kit", () => {
  it("renders every icon as decorative SVG", () => {
    const { container } = render(<div>{ICON_NAMES.map((n) => <Icon key={n} name={n} />)}</div>);
    const svgs = container.querySelectorAll("svg");
    expect(svgs.length).toBe(ICON_NAMES.length);
    svgs.forEach((s) => expect(s).toHaveAttribute("aria-hidden", "true"));
  });

  it("Button: variants, icon-only names, loading ignores presses but keeps focus", async () => {
    const onClick = vi.fn();
    const onSave = vi.fn();
    render(
      <>
        <Button variant="primary" icon="play" onClick={onClick}>Launch</Button>
        <Button icon="refresh" aria-label="Refresh list" />
        <Button loading onClick={onSave}>Saving</Button>
      </>,
    );
    const launch = screen.getByRole("button", { name: "Launch" });
    expect(launch).toHaveClass("btn", "btn-primary");
    expect(launch).toHaveAttribute("type", "button");
    await userEvent.click(launch);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Refresh list" })).toHaveClass("btn-icon");
    const saving = screen.getByRole("button", { name: "Saving" });
    expect(saving).not.toBeDisabled();
    expect(saving).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(saving);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Badge maps tone to a pill class", () => {
    render(<Badge tone="ok" dot>Running</Badge>);
    expect(screen.getByText("Running")).toHaveClass("pill", "ok");
  });

  it("SegmentedControl presses one option at a time", async () => {
    function Demo() {
      const [v, setV] = useState<"a" | "b">("a");
      return <SegmentedControl label="View" value={v} onChange={setV} options={[{ id: "a", label: "Alpha" }, { id: "b", label: "Beta", count: 3 }]} />;
    }
    render(<Demo />);
    expect(screen.getByRole("group", { name: "View" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Beta" }));
    expect(screen.getByRole("button", { name: "Beta" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute("aria-pressed", "false");
  });

  it("Toggle is a labelled switch", async () => {
    const onChange = vi.fn();
    render(<Toggle label="Share results" hint="Opt in" checked={false} onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: /share results/i });
    await userEvent.click(sw);
    expect(onChange).toHaveBeenCalled();
  });

  it("Select wraps its control in the label", () => {
    render(<Select label="Suite" value="quick" onChange={() => {}}><option value="quick">Quick</option></Select>);
    expect((screen.getByLabelText("Suite") as HTMLSelectElement).value).toBe("quick");
  });

  it("ProgressBar reports a percentage, or none when indeterminate", () => {
    render(
      <>
        <ProgressBar label="Download" value={25} max={100} />
        <ProgressBar label="Waiting" value={null} />
      </>,
    );
    expect(screen.getByRole("progressbar", { name: "Download" })).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByRole("progressbar", { name: "Waiting" })).not.toHaveAttribute("aria-valuenow");
  });

  it("Stat and EmptyState render their content", () => {
    render(
      <>
        <Stat label="Engines" value={2} unit="running" hint="LM Studio, llama.cpp" />
        <EmptyState title="Nothing here" action={<Button>Do it</Button>}>Some help.</EmptyState>
      </>,
    );
    expect(screen.getByText("Engines")).toBeInTheDocument();
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Do it" })).toBeInTheDocument();
  });

  it("Modal is a labelled dialog that closes on Escape and on its close button", async () => {
    const onClose = vi.fn();
    render(<Modal title="Launch Strata" onClose={onClose}><input aria-label="Port" /></Modal>);
    const dialog = screen.getByRole("dialog", { name: "Launch Strata" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("button", { name: /close dialog/i })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /close dialog/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("Drawer is a labelled dialog", () => {
    render(<Drawer title="Console" onClose={() => {}}>log</Drawer>);
    expect(screen.getByRole("dialog", { name: "Console" })).toBeInTheDocument();
  });

  it("Menu opens, moves with arrow keys, runs an item and closes", async () => {
    const onSelect = vi.fn();
    render(<Menu label="More actions" items={[{ label: "Open console", onSelect }, { label: "Website", href: "https://example.org" }]} />);
    const trigger = screen.getByRole("button", { name: "More actions" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open console" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Website" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // Focus goes back to the trigger, not to the page.
    expect(trigger).toHaveFocus();
  });

  it("Field names its control by the label alone; the hint and help are separate", () => {
    render(<Select label="Engine" help={<button type="button" aria-label="What is Engine?">?</button>} hint="Running at http://127.0.0.1:1235" value="a" onChange={() => {}}><option value="a">A</option></Select>);
    const select = screen.getByRole("combobox", { name: "Engine" });
    expect(select).toHaveAccessibleDescription("Running at http://127.0.0.1:1235");
    render(<Toggle label="Share results" hint="Opt in" checked={false} onChange={() => {}} />);
    expect(screen.getByRole("switch", { name: "Share results" })).toHaveAccessibleDescription("Opt in");
  });

  it("A toast with a button stays 20 s and pauses while hovered", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    function Demo() {
      const notify = useToast();
      return <Button onClick={() => notify({ title: "Chat deleted", action: { label: "Undo", onClick: () => {} }, duration: 8000 })}>Go</Button>;
    }
    render(<ToastProvider><Demo /></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    act(() => { vi.advanceTimersByTime(10000); });
    expect(screen.getByText("Chat deleted")).toBeInTheDocument();
    await userEvent.hover(screen.getByText("Chat deleted"));
    act(() => { vi.advanceTimersByTime(30000); });
    expect(screen.getByText("Chat deleted")).toBeInTheDocument();
    await userEvent.unhover(screen.getByText("Chat deleted"));
    act(() => { vi.advanceTimersByTime(21000); });
    expect(screen.queryByText("Chat deleted")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("Toasts appear, can be dismissed, and expire", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    function Demo() {
      const notify = useToast();
      return <Button onClick={() => notify({ title: "Benchmark finished", text: "quick suite", tone: "ok", duration: 1000 })}>Go</Button>;
    }
    render(<ToastProvider><Demo /></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByText("Benchmark finished")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1100); });
    expect(screen.queryByText("Benchmark finished")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    await userEvent.click(screen.getByRole("button", { name: /dismiss notification/i }));
    expect(screen.queryByText("Benchmark finished")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("useToast without a provider is a harmless no-op", async () => {
    function Demo() {
      const notify = useToast();
      return <Button onClick={() => notify({ title: "x" })}>Go</Button>;
    }
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.queryByText("x")).not.toBeInTheDocument();
  });
});
