// Error boundaries: a render error in one page shows a fallback for that page only, so the
// sidebar, the status bar and the always-mounted Chat survive. Every caught error goes to
// anvil.log through `api.logFrontend`.
import { t } from "../lib/i18n";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { api } from "../lib/api";
import { Button } from "./ui/Button";
import { ReportProblemButton } from "./help/ReportProblem";

/** Send a UI error to anvil.log (best effort: logging must never throw). */
export function logUiError(what: string, e: unknown, extra?: string) {
  const text = e instanceof Error ? `${e.name}: ${e.message}${e.stack ? `\n${e.stack}` : ""}` : String(e);
  try {
    void Promise.resolve()
      .then(() => api.logFrontend("error", `${what}: ${text}${extra ? `\n${extra}` : ""}`))
      .catch(() => { /* ignore: logging is best effort */ });
  } catch {
    /* ignore: logging is best effort */
  }
}

/** The text "Copy details" puts on the clipboard. Pure. */
export function errorDetails(area: string, error: Error, componentStack?: string | null): string {
  return [t("Anvil: {area} hit an error", { area }), `${error.name}: ${error.message}`, error.stack ?? "", componentStack ? `Components:${componentStack}` : ""].filter(Boolean).join("\n");
}

interface Props {
  /** What it guards, for the message and the log ("the Engines page", "Chat"). */
  area: string;
  children: ReactNode;
  /** Root boundary: no app chrome is left, so it offers Reload only. */
  root?: boolean;
}

interface State {
  error: Error | null;
  stack: string | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, stack: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ stack: info.componentStack ?? null });
    logUiError(`render error in ${this.props.area}`, error, info.componentStack ?? undefined);
  }

  private copy = () => {
    const { error, stack } = this.state;
    if (!error) return;
    const text = errorDetails(this.props.area, error, stack);
    void navigator.clipboard?.writeText(text).then(() => this.setState({ copied: true })).catch(() => { /* ignore: the details are on screen */ });
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="notice error" role="alert" style={{ margin: 16 }}>
        <div className="notice-body">
          <strong>{this.props.root ? t("Anvil hit an error") : t("{area} hit an error", { area: capitalize(this.props.area) })}</strong>
          <p className="small" style={{ margin: "6px 0", whiteSpace: "pre-wrap" }}>{error.message || String(error)}</p>
          <p className="small muted" style={{ margin: "6px 0" }}>{t("It was written to logs/anvil.log.")}{" "}{this.props.root ? "" : t("The rest of the app still works.")}</p>
          <div className="row" style={{ gap: 8 }}>
            {!this.props.root && <Button size="sm" onClick={() => this.setState({ error: null, stack: null })}>{t("Try again")}</Button>}
            <Button size="sm" icon="refresh" onClick={() => window.location.reload()}>{t("Reload page")}</Button>
            <Button size="sm" variant="ghost" onClick={this.copy}>{copied ? t("Copied") : t("Copy details")}</Button>
            <ReportProblemButton size="sm" variant="ghost" what={t("{area} hit an error. What I was doing:", { area: capitalize(this.props.area) })} logs={errorDetails(this.props.area, error, this.state.stack)} />
          </div>
        </div>
      </div>
    );
  }
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Log errors no boundary sees: thrown in event handlers and timers, and rejected promises
 *  nobody caught. Call once at start-up. */
export function installGlobalErrorLogging() {
  if (typeof window === "undefined") return;
  window.addEventListener("error", (e) => logUiError("uncaught error", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => logUiError("unhandled rejection", e.reason));
}
