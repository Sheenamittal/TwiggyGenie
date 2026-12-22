import { useState } from "react";
import { ALLERGENS, CITIES, api } from "./api";

type Props = { onToken: (token: string) => void };

export function Auth({ onToken }: Props) {
  const [mode, setMode] = useState<"demo" | "signup" | "login">("demo");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState(500);
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const profile = { name, diet, allergens, city, budget, address_text: address || undefined };
  const toggle = (a: string) => setAllergens((list) => (list.includes(a) ? list.filter((x) => x !== a) : [...list, a]));

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const out = mode === "demo" ? await api("/api/eval/token", "", { method: "POST", body: JSON.stringify(profile) })
        : mode === "signup" ? await api("/api/auth/signup", "", { method: "POST", body: JSON.stringify({ email, password, ...profile }) })
        : await api("/api/auth/login", "", { method: "POST", body: JSON.stringify({ email, password }) });
      onToken(out.token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const needsProfile = mode !== "login";
  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="brand big"><span className="mark">T</span> Twiggy <em>Genie</em></div>
        <p className="lede">Order food by talking. Genie checks every dish against your diet and allergies in code, and shows you its work.</p>
        <div className="tabs">
          {([["demo", "Quick start"], ["signup", "Create account"], ["login", "Sign in"]] as const).map(([key, label]) => (
            <button key={key} className={mode === key ? "tab on" : "tab"} onClick={() => setMode(key)}>{label}</button>
          ))}
        </div>
        {mode !== "demo" && (
          <div className="fields">
            <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" /></label>
            <label>Password<input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder="8+ characters" /></label>
          </div>
        )}
        {needsProfile && (
          <>
            {mode === "signup" && <div className="fields"><label>Name<input value={name} onChange={(e) => setName(e.target.value)} /></label></div>}
            <div className="group"><span className="label">Diet</span>
              <div className="seg">{[["veg", "Veg"], ["eggetarian", "Eggetarian"], ["jain", "Jain"], ["nonveg", "Non-veg"]].map(([v, l]) => (
                <button key={v} className={diet === v ? "seg-btn on" : "seg-btn"} onClick={() => setDiet(v)}>{l}</button>))}</div>
            </div>
            <div className="group"><span className="label">Allergies</span>
              <div className="chips">{ALLERGENS.map((a) => (
                <button key={a} className={allergens.includes(a) ? "chip on danger" : "chip"} onClick={() => toggle(a)}>{a.replace("_", " ")}</button>))}</div>
            </div>
            <div className="row">
              <label>City<select value={city} onChange={(e) => setCity(e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
              <label>Default budget (₹)<input type="number" min={0} value={budget} onChange={(e) => setBudget(Number(e.target.value))} /></label>
            </div>
            {mode === "signup" && <div className="fields"><label>Delivery address<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={`Home, ${city}`} /></label></div>}
          </>
        )}
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy} onClick={submit}>{busy ? "One moment…" : mode === "demo" ? "Start ordering" : mode === "signup" ? "Create account" : "Sign in"}</button>
        {mode === "demo" && <p className="fine">Quick start makes a throwaway profile so you can try Genie right away.</p>}
      </div>
    </div>
  );
}
