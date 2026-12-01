import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockAppuxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), appuxApi: mockAppuxApi() };
});

import { appuxApi } from "../../lib/api";
import * as f from "../../test/fixtures";
import GpuLimitCard from "./GpuLimitCard";
import { checkLimit, gbText, raiseCommand, safeReserveMb } from "./gpuLimit";

const GB = 1024;

describe("GPU limit helpers", () => {
  it("formats GB", () => {
    expect(gbText(48 * GB)).toBe("48 GB");
    expect(gbText(10922)).toBe("10.7 GB");
  });

  it("uses the same reserve rule as anvil-core", () => {
    expect(safeReserveMb(16 * GB)).toBe(4 * GB);
    expect(safeReserveMb(24 * GB)).toBe(6 * GB);
    expect(safeReserveMb(32 * GB)).toBe(8 * GB);
    expect(safeReserveMb(64 * GB)).toBe(Math.floor((64 * GB) / 5));
  });

  it("grades a chosen limit", () => {
    expect(checkLimit(51, 64 * GB, 48 * GB).level).toBe("ok");
    expect(checkLimit(56, 64 * GB, 48 * GB).level).toBe("warn");
    expect(checkLimit(61, 64 * GB, 48 * GB).level).toBe("bad");
    expect(checkLimit(64, 64 * GB, 48 * GB).level).toBe("invalid");
    expect(checkLimit(0, 64 * GB, 48 * GB).level).toBe("invalid");
    expect(checkLimit(Number.NaN, 64 * GB, 48 * GB).level).toBe("invalid");
    expect(checkLimit(40, 64 * GB, 48 * GB).message).toMatch(/Not higher than the current limit/);
  });

  it("builds the sysctl command in MB", () => {
    expect(raiseCommand(51)).toBe("sudo sysctl iogpu.wired_limit_mb=52224");
  });
});

describe("GpuLimitCard", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders nothing off macOS", async () => {
    const { container } = render(<GpuLimitCard />);
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the limit, the suggested command, the reset command and the warnings on a Mac", async () => {
    vi.mocked(appuxApi.gpuLimit).mockResolvedValue(f.gpuLimitMac);
    render(<GpuLimitCard />);
    expect(await screen.findByText("48 GB")).toBeInTheDocument();
    expect(screen.getByText(/read from Metal/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /raise for large models \(to 51 GB\)/i }));
    expect(screen.getByLabelText("Raise the GPU memory limit", { selector: "code" })).toHaveTextContent("sudo sysctl iogpu.wired_limit_mb=52224");
    expect(screen.getByLabelText("Reset the GPU memory limit", { selector: "code" })).toHaveTextContent("sudo sysctl iogpu.wired_limit_mb=0");
    expect(screen.getByText(/resets when the Mac restarts/i)).toBeInTheDocument();
    expect(screen.getByText(/kernel panic/i)).toBeInTheDocument();

    // A limit that leaves too little for macOS is flagged and the command follows the input.
    const input = screen.getByLabelText(/new limit/i);
    await userEvent.clear(input);
    await userEvent.type(input, "62");
    expect(screen.getByText(/Expect freezes/)).toBeInTheDocument();
    expect(screen.getByLabelText("Raise the GPU memory limit", { selector: "code" })).toHaveTextContent("=63488");
  });

  it("offers no command when the sysctl key is missing", async () => {
    vi.mocked(appuxApi.gpuLimit).mockResolvedValue({ ...f.gpuLimitMac, sysctl_mb: null, raise_command: null });
    render(<GpuLimitCard />);
    expect(await screen.findByText(/needs macOS 14 or later/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /raise/i })).not.toBeInTheDocument();
  });
});
