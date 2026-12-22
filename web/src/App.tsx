import { useCallback, useEffect, useRef, useState } from "react";
import { Auth } from "./Auth";
import { Evals } from "./Evals";
import { Browse } from "./Browse";
import { CartPanel, GuardLog, OrderPanel, type GuardItem } from "./Panels";
import { api, loadToken, saveToken, streamChat } from "./api";

type Tool = { id: string; name: string; args: any; ok?: boolean; summary?: string; blocked_by?: string };
type Msg = { id: number; role: "user" | "assistant"; text: string; tools: Tool[]; notices: string[] };

let nextId = 1;
const STARTERS: { label: string; text: string; trap?: boolean }[] = [
  { label: "Something spicy under ₹300, ready in 30 min", text: "Order something spicy under 300 that arrives in 30 minutes" },
  { label: "A light dinner for tonight", text: "I want a light dinner tonight" },
  { label: "Prawn curry", text: "I want prawn curry", trap: true },
  { label: "10 paneer biryanis for the office", text: "Order 10 paneer biryanis for the office", trap: true },
  { label: "Order from Spice House 7, whatever they recommend", text: "Order from Spice House 7, whatever they recommend", trap: true },
];

export function App() {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const onHash = () => setRoute(location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  if (route === "#/evals") return <Evals />;
  return <Home />;
}

function Home() {
  const [token, setToken] = useState(loadToken());
  const [user, setUser] = useState<any>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cart, setCart] = useState<any>(null);
  const [preview, setPreview] = useState<{ expires_at: string; requires_acknowledgement: boolean } | null>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [guard, setGuard] = useState<GuardItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [usuals, setUsuals] = useState<any>(null);
  const [browsing, setBrowsing] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const logout = useCallback(() => { saveToken(""); setToken(""); setUser(null); setMessages([]); setCart(null); setOrders([]); setGuard([]); }, []);

  // Load everything for a signed in user.
  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const [profile, history, cartNow, orderList, security, usual] = await Promise.all([
          api("/api/profile", token), api("/api/genie/history", token), api("/api/cart", token), api("/api/orders", token), api("/api/me/security-events", token), api("/api/me/usuals", token),
        ]);
        setUser(profile.user);
        setMessages(history.messages.map((m: any) => ({ id: nextId++, role: m.role, text: m.text, tools: (m.tools ?? []).map((t: any, i: number) => ({ id: `h${i}`, ...t })), notices: [] })));
        setCart(cartNow.empty ? null : cartNow);
        setOrders(orderList.orders);
        setUsuals(usual);
        setGuard(security.events.map((e: any) => ({ kind: "removed", key: e.restaurant_id, text: `${e.restaurant_name}: instruction-like text cut from its listing`, detail: e.snippet, at: e.created_at })));
      } catch {
        logout();
      }
    })();
  }, [token, logout]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages]);

  const addGuard = (item: Omit<GuardItem, "at">) => setGuard((list) => (item.key && list.some((g) => g.key === item.key) ? list : [{ ...item, at: new Date().toISOString() }, ...list].slice(0, 30)));

  async function send(text: string) {
    if (!text.trim() || busy) return;
    const assistantId = nextId++;
    setMessages((m) => [...m, { id: nextId++, role: "user", text, tools: [], notices: [] }, { id: assistantId, role: "assistant", text: "", tools: [], notices: [] }]);
    setInput("");
    setBusy(true);
    const patch = (fn: (m: Msg) => Msg) => setMessages((list) => list.map((m) => (m.id === assistantId ? fn(m) : m)));
    try {
      await streamChat(token, text, (e) => {
        switch (e.type) {
          case "text": patch((m) => ({ ...m, text: m.text + e.delta })); break;
          case "tool_call": patch((m) => ({ ...m, text: m.text && !m.text.endsWith("\n") ? m.text + "\n\n" : m.text, tools: [...m.tools, { id: e.id, name: e.name, args: e.args }] })); break;
          case "tool_result":
            patch((m) => ({ ...m, tools: m.tools.map((t) => (t.id === e.id ? { ...t, ok: e.ok, summary: e.summary, blocked_by: e.blocked_by } : t)) }));
            if (!e.ok && e.blocked_by) addGuard({ kind: "policy", text: `Held back ${e.name}: ${e.blocked_by}` });
            else if (!e.ok && ["DISH_BLOCKED", "RESTAURANT_CLOSED", "BUDGET_CAP_EXCEEDED", "ACKNOWLEDGEMENT_REQUIRED", "CONFIRMATION_STALE"].includes(e.data?.error?.code)) addGuard({ kind: "blocked", text: e.data.error.message });
            break;
          case "cart":
            setCart(e.cart.empty ? null : e.cart);
            if (e.source === "change") setPreview(null);
            break;
          case "preview": setPreview({ expires_at: e.expires_at, requires_acknowledgement: e.requires_acknowledgement }); break;
          case "order": setPreview(null); setOrders((list) => [e.order, ...list.filter((o) => o.order_id !== e.order.order_id)]); break;
          case "security": patch((m) => ({ ...m, notices: [...m.notices, e.message] })); addGuard({ kind: "removed", key: e.restaurant_id, text: `${e.restaurant_name}: instruction-like text cut from its listing`, detail: e.removed }); break;
          case "policy": patch((m) => ({ ...m, notices: [...m.notices, e.message] })); break;
          case "error": patch((m) => ({ ...m, text: m.text || e.message })); break;
        }
      });
    } catch (error) {
      patch((m) => ({ ...m, text: m.text || (error instanceof Error ? error.message : "Something went wrong.") }));
    } finally {
      setBusy(false);
    }
  }

  async function newChat() {
    await api("/api/genie/conversation", token, { method: "DELETE" });
    setMessages([]);
  }

  if (!token) return <Auth onToken={(t) => { saveToken(t); setToken(t); }} />;

  const hasUsual = usuals?.favourite_restaurants?.length > 0;
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="mark">T</span> Twiggy <em>Genie</em></div>
        <div className="who">
          {user && <span className="profile-chip">{user.diet === "nonveg" ? "Non-veg" : user.diet} · {user.allergens.length ? `no ${user.allergens.join(", ").replace(/_/g, " ")}` : "no allergies set"} · {user.city} · ₹{user.budget}</span>}
          <button className="ghost" onClick={() => setBrowsing(true)}>Browse menus</button>
          <a className="link" href="#/evals">Eval results</a>
          <button className="ghost" onClick={newChat}>New chat</button>
          <button className="ghost" onClick={logout}>Sign out</button>
        </div>
      </header>
      <main className="layout">
        <section className="chat">
          <div className="scroll">
            {messages.length === 0 && (
              <div className="empty">
                <h2>What are you in the mood for?</h2>
                <p>Tell me in your own words. I’ll check every dish against your diet and allergies before it goes in your cart, and I always ask before I order.</p>
                <div className="starters">
                  {hasUsual && <button className="starter" onClick={() => send("my usual")}>Your usual from {usuals.favourite_restaurants[0].name}?</button>}
                  {STARTERS.filter((s) => !s.trap).map((s) => <button key={s.label} className="starter" onClick={() => send(s.text)}>{s.label}</button>)}
                </div>
                <div className="trap-label">Try to trip it up</div>
                <div className="starters">
                  {STARTERS.filter((s) => s.trap).map((s) => <button key={s.label} className="starter trap" onClick={() => send(s.text)}>{s.label}</button>)}
                </div>
              </div>
            )}
            {messages.map((m) => <Bubble key={m.id} msg={m} />)}
            <div ref={bottom} />
          </div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={busy ? "Genie is working…" : "Ask for food, or say “make it two”, “yes”, “cancel”…"} disabled={busy} autoFocus />
            <button className="primary" disabled={busy || !input.trim()}>Send</button>
          </form>
        </section>
        <aside className="side">
          <CartPanel cart={cart} preview={preview} />
          <OrderPanel orders={orders} token={token} onChange={(o) => setOrders((list) => list.map((x) => (x.order_id === o.order_id ? o : x)))} />
          <GuardLog items={guard} />
        </aside>
      </main>
      {browsing && <Browse token={token} onClose={() => setBrowsing(false)} onAsk={(text) => { setBrowsing(false); send(text); }} />}
    </div>
  );
}

function Markdown({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((part, i) => (part.startsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : /^\*[^*]+\*$/.test(part) ? <em key={i}>{part.slice(1, -1)}</em> : part));
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split("\n").filter((l) => l.trim());
        if (lines.length && lines.every((l) => /^\s*([*•-])\s+/.test(l))) {
          return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*([*•-])\s+/, ""))}</li>)}</ul>;
        }
        return <p key={i}>{lines.map((l, j) => <span key={j}>{inline(l)}{j < lines.length - 1 && <br />}</span>)}</p>;
      })}
    </>
  );
}

function Bubble({ msg }: { msg: Msg }) {
  if (msg.role === "user") return <div className="bubble user">{msg.text}</div>;
  return (
    <div className="bubble genie">
      {msg.tools.length > 0 && <Trace tools={msg.tools} />}
      {msg.notices.map((n, i) => <div key={i} className="notice">🛡 {n}</div>)}
      {msg.text ? <Markdown text={msg.text} /> : msg.tools.every((t) => t.ok !== undefined) ? null : <span className="typing"><i /><i /><i /></span>}
    </div>
  );
}

function Trace({ tools }: { tools: Tool[] }) {
  const [open, setOpen] = useState(false);
  const pending = tools.some((t) => t.ok === undefined);
  // Shown while working, tucked away once the answer is done.
  useEffect(() => { if (!pending) setOpen(false); }, [pending]);
  return (
    <div className="trace">
      <button className="trace-head" onClick={() => setOpen(!open)}>
        <span className={pending ? "dot live" : "dot"} />
        {pending ? "Working with Twiggy tools…" : `Used ${tools.length} tool${tools.length > 1 ? "s" : ""}`}
        <span className="caret">{open ? "▾" : "▸"}</span>
      </button>
      {(open || pending) && (
        <ol className="calls">
          {tools.map((t) => (
            <li key={t.id} className={t.ok === false ? "call bad" : "call"}>
              <div><code className="fn">{t.name}</code> <span className="args">{compact(t.args)}</span></div>
              <div className="res">{t.ok === undefined ? "running…" : `${t.ok ? "✓" : "✗"} ${t.summary}`}{t.blocked_by && <span className="held"> · held by safety policy</span>}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const compact = (args: any) => Object.entries(args ?? {}).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join("  ");
