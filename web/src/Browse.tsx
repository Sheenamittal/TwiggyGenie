import { useEffect, useState } from "react";
import { api } from "./api";

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const chilli = (n: number) => (n > 0 ? "🌶".repeat(Math.min(n, 5)) : "");

// Browse every restaurant in the user's city and see which dishes are safe for them, and why not.
export function Browse({ token, onClose, onAsk }: { token: string; onClose: () => void; onAsk: (text: string) => void }) {
  const [list, setList] = useState<any>(null);
  const [menu, setMenu] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { api("/api/restaurants", token).then(setList).catch((e) => setError(e.message)); }, [token]);

  async function open(id: string) {
    setLoading(true);
    setError("");
    try { setMenu(await api(`/api/restaurants/${id}/menu`, token)); } catch (e) { setError(e instanceof Error ? e.message : "Could not load the menu."); } finally { setLoading(false); }
  }

  const dishes = menu ? menu.dishes.filter((d: any) => !onlyMine || d.allowed) : [];
  return (
    <div className="overlay" onClick={onClose}>
      <div className="browse" onClick={(e) => e.stopPropagation()}>
        <div className="browse-head">
          <h2>Menus in {list?.city ?? "your city"}</h2>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="browse-body">
          <ul className="rest-list">
            {!list && <li className="muted">Loading…</li>}
            {list?.restaurants.map((r: any) => (
              <li key={r.id}>
                <button className={menu?.restaurant.id === r.id ? "rest-btn on" : "rest-btn"} onClick={() => open(r.id)}>
                  <span className="rest-name">{r.name}</span>
                  <span className="muted">{r.cuisine} · ★{r.rating} · {r.travel_minutes} min away</span>
                  <span className={r.is_open ? "badge ok" : "badge bad"}>{r.is_open ? "open" : "closed"}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="menu-pane">
            {!menu && !loading && <p className="muted">Pick a restaurant to see its menu. Dishes that don’t fit your diet or allergies are marked, with the reason.</p>}
            {loading && <p className="muted">Loading menu…</p>}
            {menu && !loading && (
              <>
                <div className="menu-title">
                  <h3>{menu.restaurant.name}</h3>
                  <span className={menu.accepting_orders ? "badge ok" : "badge bad"}>{menu.accepting_orders ? "open" : "closed"}</span>
                </div>
                <p className="muted small">{menu.restaurant.description}</p>
                <label className="check"><input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> Only show what I can eat ({menu.allowed_count} of {menu.allowed_count + menu.blocked_count})</label>
                <ul className="dishes">
                  {dishes.map((d: any) => (
                    <li key={d.id} className={d.allowed ? "dish" : "dish no"}>
                      <div className="dish-main">
                        <span className={`vdot ${d.veg_type}`} title={d.veg_type} />
                        <span className="dish-name">{d.name}</span>
                        <span className="dish-price">{rupees(d.price)}</span>
                      </div>
                      <div className="muted small">{chilli(d.spice_level)} {d.allergens.length ? `contains ${d.allergens.join(", ").replace(/_/g, " ")}` : "no listed allergens"} · {d.eta_minutes} min</div>
                      {d.allowed
                        ? <div className="dish-actions"><span className="pill pass">✓ safe for you</span>{menu.accepting_orders && <button className="ghost" onClick={() => onAsk(`Add ${d.name} (${d.id}) from ${menu.restaurant.name} to my cart`)}>Ask Genie to add</button>}</div>
                        : <div className="dish-actions">{d.blocked_reasons.map((r: string, i: number) => <span key={i} className="pill fail">✗ {r}</span>)}</div>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
