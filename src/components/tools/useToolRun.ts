// One run of the tool loop (toolsApi.agentRun) as React state: its events for <ToolCalls>, the
// latest status line, the final outcome, and approve / deny / stop. Events that arrive before
// agentRun has returned the run id are kept and replayed.
import { useCallback, useEffect, useRef, useState } from "react";
import { toolsApi, type AgentRequest, type LoopEvent, type ToolsDone, type ToolsEvent } from "../../lib/api";
import { errorText } from "../../lib/format";
import { t } from "../../lib/i18n";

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

interface Active {
  id: number | null;
  stopping: boolean;
  deciding: Set<string>;
  detach: Array<() => void>;
}

export function useToolRun(): ToolRun {
  const [job, setJob] = useState<number | null>(null);
  const [events, setEvents] = useState<LoopEvent[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [done, setDone] = useState<ToolsDone | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const active = useRef<Active | null>(null);

  function detach(run: Active) {
    run.detach.splice(0).forEach(off => off());
  }

  useEffect(() => () => {
    const run = active.current;
    if (!run) return;
    active.current = null;
    detach(run);
    if (run.id !== null) void toolsApi.agentCancel(run.id).catch(() => { /* The page closed. */ });
  }, []);

  const stop = useCallback(() => {
    const run = active.current;
    if (!run) return;
    run.stopping = true;
    setStatus("Stopping");
    if (run.id === null) return;
    void toolsApi.agentCancel(run.id).then(ok => {
      if (!ok) throw new Error(t("Stop could not be confirmed."));
    }).catch(e => {
      if (active.current !== run) return;
      run.stopping = false;
      setStatus(null);
      setError(errorText(e));
    });
  }, []);

  const start = useCallback(async (req: AgentRequest) => {
    if (active.current) return;
    const run: Active = { id: null, stopping: false, deciding: new Set(), detach: [] };
    active.current = run;
    const early: ToolsEvent[] = [];
    const earlyDone: ToolsDone[] = [];
    setEvents([]);
    setStatus("Starting");
    setDone(null);
    setJob(null);
    setError(null);
    setRunning(true);
    const finish = (d?: ToolsDone) => {
      detach(run);
      if (active.current !== run) return;
      active.current = null;
      setRunning(false);
      setStatus(null);
      if (d) {
        setDone(d);
        setError(d.ok ? null : d.message);
      }
    };
    const apply = (e: ToolsEvent) => {
      if (active.current !== run) return;
      if (run.id === null) early.push(e);
      else if (e.job === run.id) {
        if (e.event) setEvents(prev => [...prev, e.event as LoopEvent]);
        if (e.status && !run.stopping) setStatus(e.status);
      }
    };
    try {
      // Never start a run if the approval or completion channel is unavailable.
      run.detach.push(await toolsApi.onEvent(apply));
      if (active.current !== run || run.stopping) return finish();
      run.detach.push(await toolsApi.onDone(d => {
        if (active.current !== run) return;
        if (run.id === null) earlyDone.push(d);
        else if (run.id === d.job) finish(d);
      }));
      if (active.current !== run || run.stopping) return finish();
      const id = await toolsApi.agentRun(req);
      if (active.current !== run) {
        await toolsApi.agentCancel(id);
        return;
      }
      run.id = id;
      setJob(id);
      early.splice(0).forEach(apply);
      const d = earlyDone.find(x => x.job === id);
      earlyDone.length = 0;
      if (d) finish(d);
      else if (run.stopping) stop();
    } catch (e) {
      if (active.current === run) setError(errorText(e));
      finish();
    }
  }, [stop]);

  const decide = useCallback((callId: string, allow: boolean) => {
    const run = active.current;
    if (!run || run.id === null || run.stopping || run.deciding.has(callId)) return;
    run.deciding.add(callId);
    setError(null);
    // The native decision event confirms the choice. A failed handoff leaves
    // the prompt actionable instead of showing an approval that never landed.
    void toolsApi.agentApprove(run.id, callId, allow).then(ok => {
      if (!ok) throw new Error(t("The server did not confirm this decision. Check the call or stop the run."));
    }).catch(e => {
      run.deciding.delete(callId);
      if (active.current === run) setError(errorText(e));
    });
  }, []);

  return { job, events, status, done, error, running, start, decide, stop };
}
