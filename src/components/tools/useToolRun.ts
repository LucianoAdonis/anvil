// One run of the tool loop (toolsApi.agentRun) as React state: its events for <ToolCalls>, the
// latest status line, the final outcome, and approve / deny / stop. Events that arrive before
// agentRun has returned the run id are kept and replayed.
import { useCallback, useEffect, useRef, useState } from "react";
import { toolsApi, type AgentRequest, type LoopEvent, type ToolsDone, type ToolsEvent } from "../../lib/api";
import { errorText } from "../../lib/format";

export interface ToolRun {
  job: number | null;
  events: LoopEvent[];
  status: string | null;
  done: ToolsDone | null;
  error: string | null;
  running: boolean;
  start: (req: AgentRequest) => Promise<void>;
  decide: (callId: string, allow: boolean) => void;
  stop: () => void;
}

export function useToolRun(): ToolRun {
  const [job, setJob] = useState<number | null>(null);
  const [events, setEvents] = useState<LoopEvent[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [done, setDone] = useState<ToolsDone | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const jobRef = useRef<number | null>(null);
  const early = useRef<ToolsEvent[]>([]);
  const earlyDone = useRef<ToolsDone[]>([]);

  const apply = useCallback((e: ToolsEvent) => {
    if (e.event) setEvents((prev) => [...prev, e.event as LoopEvent]);
    if (e.status) setStatus(e.status);
  }, []);
  const finish = useCallback((d: ToolsDone) => {
    setDone(d);
    setRunning(false);
    setStatus(null);
    if (!d.ok) setError(d.message);
  }, []);

  useEffect(() => {
    let disposed = false;
    let offEvent: (() => void) | null = null;
    let offDone: (() => void) | null = null;
    toolsApi.onEvent((e) => {
      if (jobRef.current === null) early.current.push(e);
      else if (e.job === jobRef.current) apply(e);
    }).then((f) => { if (disposed) f(); else offEvent = f; });
    toolsApi.onDone((d) => {
      if (jobRef.current === null) earlyDone.current.push(d);
      else if (d.job === jobRef.current) finish(d);
    }).then((f) => { if (disposed) f(); else offDone = f; });
    return () => { disposed = true; offEvent?.(); offDone?.(); };
  }, [apply, finish]);

  const start = useCallback(async (req: AgentRequest) => {
    setEvents([]);
    setStatus("Starting");
    setDone(null);
    setError(null);
    setRunning(true);
    jobRef.current = null;
    early.current = [];
    earlyDone.current = [];
    try {
      const id = await toolsApi.agentRun(req);
      jobRef.current = id;
      setJob(id);
      early.current.filter((e) => e.job === id).forEach(apply);
      const d = earlyDone.current.find((x) => x.job === id);
      if (d) finish(d);
    } catch (e) {
      setError(errorText(e));
      setRunning(false);
      setStatus(null);
    }
  }, [apply, finish]);

  const decide = useCallback((callId: string, allow: boolean) => {
    const id = jobRef.current;
    if (id === null) return;
    // Show the decision at once; the loop confirms it with its own event.
    setEvents((prev) => [...prev, { type: "decision", id: callId, approved: allow, automatic: false }]);
    void toolsApi.agentApprove(id, callId, allow);
  }, []);

  const stop = useCallback(() => {
    const id = jobRef.current;
    if (id !== null) void toolsApi.agentCancel(id);
  }, []);

  return { job, events, status, done, error, running, start, decide, stop };
}
