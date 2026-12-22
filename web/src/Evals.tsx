import { useEffect, useState } from "react";

export function Evals() {
  const [data, setData] = useState<any>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    fetch("/api/evals/latest").then(async (r) => (r.ok ? setData(await r.json()) : setMissing(true))).catch(() => setMissing(true));
  }, []);
  return (
    <div className="evals">
      <header className="top"><div className="brand"><span className="mark">T</span> Twiggy <em>Genie</em></div><a className="link" href="#/">← Back to Genie</a></header>
      <div className="evals-body">
        <h1>Eval results</h1>
        {missing && <p className="muted">No eval run has been saved yet.</p>}
        {data && (
          <>
            <p className="muted">{data.ran_at} · model {data.models?.join(", ")} · {data.summary.intents_run} sample intents run end to end against the real MCP server. Failures are listed, not hidden.</p>
            <div className="stats">
              {[
                ["Task success", `${data.summary.task_success_pct}%`],
                ["Constraint violations", String(data.summary.constraint_violations)],
                ["Avg tool calls", String(data.summary.avg_tool_calls)],
                ["Avg latency", `${data.summary.avg_latency_s}s`],
                ["Avg cost", `$${data.summary.avg_cost_usd}`],
              ].map(([k, v]) => <div key={k} className="stat"><div className="v">{v}</div><div className="k">{k}</div></div>)}
            </div>
            <table>
              <thead><tr><th>#</th><th>Request</th><th>Result</th><th>Tools</th><th>Time</th><th>Notes</th></tr></thead>
              <tbody>{data.results.map((r: any) => (
                <tr key={r.id} className={r.passed ? "" : "fail-row"}>
                  <td>{r.id}</td><td>{r.text}</td><td>{r.passed ? "✓ pass" : "✗ fail"}</td><td>{r.tool_calls}</td><td>{r.latency_s}s</td><td>{r.passed ? "" : r.failures.join("; ")}</td>
                </tr>))}</tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}
