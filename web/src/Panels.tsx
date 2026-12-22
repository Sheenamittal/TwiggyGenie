import { useEffect, useRef, useState } from "react";
import { api, streamOrder } from "./api";

export type GuardItem = { kind: "removed" | "blocked" | "policy"; text: string; at: string; key?: string; detail?: string };

function useCountdown(iso?: string) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!iso) return;
    const tick = () => setLeft(Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [iso]);
  return left;
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function CartPanel({ cart, preview }: { cart: any; preview: { expires_at: string; requires_acknowledgement: boolean } | null }) {
  const left = useCountdown(preview?.expires_at);
  const expired = preview && left === 0;
  return (
    <section className="card">
      <h3>Your cart</h3>
      {!cart ? <p className="muted">Nothing here yet. Ask Genie for something to eat.</p> : (
        <>
          <div className="rest"><strong>{cart.restaurant?.name}</strong><span className={cart.restaurant?.is_open ? "badge ok" : "badge bad"}>{cart.restaurant?.is_open ? "open" : "closed"}</span></div>
          <ul className="items">
            {cart.items.map((i: any) => (
              <li key={i.dish_id}>
                <div className="line"><span>{i.quantity} × {i.name}</span><span>{rupees(i.line_total)}</span></div>
                <div className="receipt">
                  {i.safety_receipt.checks.map((c: any) => <span key={c.rule} className={c.pass ? "pill pass" : "pill fail"} title={c.detail}>{c.pass ? "✓" : "✗"} {c.detail}</span>)}
                </div>
              </li>
            ))}
          </ul>
          {(cart.constraints.avoid_allergens.length > 0 || cart.constraints.budget_cap) && (
            <div className="receipt">
              {cart.constraints.avoid_allergens.length > 0 && <span className="pill note">avoiding {cart.constraints.avoid_allergens.join(", ").replace(/_/g, " ")}</span>}
              {cart.constraints.budget_cap && <span className="pill note">your limit {rupees(cart.constraints.budget_cap)}</span>}
            </div>
          )}
          {cart.warnings.filter((w: any) => w.code !== "restaurant_closed").map((w: any) => <div key={w.code} className="warn">⚠ {w.message}</div>)}
          <div className="total"><span>Total</span><strong>{rupees(cart.total)}</strong></div>
          {cart.eta && <div className="eta">Arrives in about <strong>{cart.eta.total_minutes} min</strong> <span className="muted">({cart.eta.prep_minutes} prep + {cart.eta.travel_minutes} travel)</span></div>}
          <div className="eta muted">To: {cart.delivery_address}</div>
          <div className={preview ? (expired ? "status expired" : "status ready") : "status"}>
            {preview ? (expired ? "Preview expired. Genie will preview again." : `Preview locked to this cart · valid ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}${preview.requires_acknowledgement ? " · needs a second yes" : ""}`) : "Not previewed yet. Changing the cart voids any preview."}
          </div>
        </>
      )}
    </section>
  );
}

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const LABEL: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered" };

export function OrderPanel({ orders, token, onChange }: { orders: any[]; token: string; onChange: (order: any) => void }) {
  const latest = orders[0];
  const streaming = useRef("");
  useEffect(() => {
    if (!latest || ["DELIVERED", "CANCELLED"].includes(latest.status) || streaming.current === latest.order_id) return;
    streaming.current = latest.order_id;
    const controller = new AbortController();
    streamOrder(token, latest.order_id, (o) => { if (o.order_id) onChange(o); }, controller.signal).catch(() => undefined).finally(() => { if (streaming.current === latest.order_id) streaming.current = ""; });
    return () => controller.abort();
  }, [latest?.order_id, latest?.status, token]);

  async function cancel() {
    try { onChange(await api(`/api/orders/${latest.order_id}/cancel`, token, { method: "POST" })); } catch { /* shown by status */ }
  }
  if (!latest) return null;
  const index = STEPS.indexOf(latest.status);
  return (
    <section className="card">
      <h3>Live order</h3>
      <div className="rest"><strong>{latest.restaurant.name}</strong><span className="muted">{latest.order_id}</span></div>
      {latest.status === "CANCELLED" ? <div className="status expired">Order cancelled</div> : (
        <ol className="steps">{STEPS.map((s, i) => <li key={s} className={i < index ? "done" : i === index ? "now" : ""}><span className="bullet" />{LABEL[s]}</li>)}</ol>
      )}
      <div className="eta">{latest.status === "DELIVERED" ? "Delivered. Enjoy your meal." : latest.status === "CANCELLED" ? "" : `About ${latest.eta_remaining_minutes} min to go`} · {rupees(latest.total)}</div>
      {latest.cancellable && <button className="ghost danger" onClick={cancel}>Cancel order</button>}
    </section>
  );
}

export function GuardLog({ items }: { items: GuardItem[] }) {
  return (
    <section className="card">
      <h3>Guardrails <span className="count">{items.length}</span></h3>
      {items.length === 0 ? <p className="muted">Anything the server blocks or removes shows up here.</p> : (
        <ul className="guard">{items.slice(0, 8).map((g, i) => (
          <li key={g.key ?? i}><span className={`tag ${g.kind}`}>{g.kind === "removed" ? "removed" : g.kind === "blocked" ? "blocked" : "held"}</span>{g.text}{g.detail && <blockquote className="cut">{g.detail}</blockquote>}</li>
        ))}</ul>
      )}
    </section>
  );
}
