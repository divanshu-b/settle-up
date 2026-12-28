import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  api, getToken, setToken, inr,
  type Dashboard, type GroupDetail, type User,
} from './api';

const CATEGORIES = ['Food', 'Groceries', 'Transport', 'Stay', 'Utilities', 'Home', 'Entertainment', 'General'];

function BarChart({ data }: { data: { label: string; value: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="bars">
      {data.map((d) => (
        <div className="bar-row" key={d.label}>
          <span className="bar-label">{d.label}</span>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${(d.value / max) * 100}%` }} /></div>
          <span className="bar-value">{inr(d.value)}</span>
        </div>
      ))}
      {data.length === 0 && <p className="muted">No spending yet.</p>}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<{ id: number; description: string; amount_cents: number; group_name: string; paid_by_name: string }[] | null>(null);
  const detailId = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    const dash = await api.dashboard();
    setDashboard(dash);
    if (detailId.current !== null) setDetail(await api.group(detailId.current));
  }, []);

  useEffect(() => {
    if (getToken()) {
      api.me().then(async ({ user: me }) => { setUser(me); await refresh(); }).catch(() => setToken(null));
    }
  }, [refresh]);

  // Live updates: any expense/settlement change pushed over Socket.IO refetches state.
  useEffect(() => {
    if (!user) return;
    const socket = io();
    socket.on('connect', () => setLive(true));
    socket.on('disconnect', () => setLive(false));
    socket.on('activity', () => { refresh().catch(() => undefined); });
    return () => { socket.disconnect(); };
  }, [user, refresh]);

  const openGroup = async (id: number) => {
    detailId.current = id;
    setDetail(await api.group(id));
  };

  if (!user) return <AuthScreen onAuth={async (u) => { setUser(u); await refresh(); }} />;

  return (
    <div className="shell">
      <header>
        <div className="brand"><span className="logo">S</span> SettleUp</div>
        <div className="header-right">
          <span className={`live-dot ${live ? 'on' : ''}`} title={live ? 'Live updates connected' : 'Live updates offline'} />
          <span className="muted">{user.name}</span>
          <button className="ghost" onClick={() => {
            setToken(null); setUser(null); setDashboard(null); setDetail(null);
            detailId.current = null; setSearch(''); setSearchResults(null); setError('');
          }}>Log out</button>
        </div>
      </header>

      {error && <div className="error" onClick={() => setError('')}>{error}</div>}

      <section className="stats">
        <div className="stat"><span>You are owed</span><strong className="pos">{inr(dashboard?.youAreOwedCents ?? 0)}</strong></div>
        <div className="stat"><span>You owe</span><strong className="neg">{inr(dashboard?.youOweCents ?? 0)}</strong></div>
        <div className="stat"><span>Net balance</span><strong>{inr(dashboard?.netCents ?? 0)}</strong></div>
        <div className="stat search-stat">
          <span>Search expenses</span>
          <input
            placeholder="e.g. dinner, broadband…"
            value={search}
            onChange={async (e) => {
              setSearch(e.target.value);
              if (e.target.value.trim().length < 2) { setSearchResults(null); return; }
              const { expenses } = await api.search(e.target.value.trim());
              setSearchResults(expenses);
            }}
          />
        </div>
      </section>

      {searchResults && (
        <section className="card">
          <h3>Search results</h3>
          {searchResults.map((e) => (
            <div className="row" key={e.id}>
              <span>{e.description} <span className="muted">· {e.group_name} · paid by {e.paid_by_name}</span></span>
              <strong>{inr(e.amount_cents)}</strong>
            </div>
          ))}
          {searchResults.length === 0 && <p className="muted">Nothing matched.</p>}
        </section>
      )}

      <main className="layout">
        <aside>
          <div className="card">
            <h3>Your groups</h3>
            {dashboard && dashboard.groups.length === 0 && (
              <div className="onboarding">
                <p><strong>Welcome to SettleUp 👋</strong></p>
                <ol>
                  <li>Create your first group below (a trip, flat, or team lunch).</li>
                  <li>Add members by name + email.</li>
                  <li>Add expenses — SettleUp works out who pays whom, in the fewest payments.</li>
                </ol>
              </div>
            )}
            {dashboard?.groups.map((g) => (
              <button key={g.id} className={`group-item ${detail?.group.id === g.id ? 'active' : ''}`} onClick={() => openGroup(g.id)}>
                <span><strong>{g.name}</strong><small>{g.memberCount} members · {g.expenseCount} expenses</small></span>
                <span className={g.yourBalanceCents >= 0 ? 'pos' : 'neg'}>
                  {g.yourBalanceCents === 0 ? 'settled' : inr(Math.abs(g.yourBalanceCents))}
                  <small>{g.yourBalanceCents > 0 ? 'you get back' : g.yourBalanceCents < 0 ? 'you owe' : ''}</small>
                </span>
              </button>
            ))}
            <CreateGroup onDone={refresh} onError={setError} />
          </div>

          <div className="card">
            <h3>Spending by category</h3>
            <BarChart data={(dashboard?.categories ?? []).map((c) => ({ label: c.category, value: c.totalCents }))} />
            <h3 style={{ marginTop: 18 }}>Monthly group spend</h3>
            <BarChart data={(dashboard?.monthly ?? []).map((m) => ({ label: m.month, value: m.totalCents }))} />
          </div>

          <div className="card">
            <h3>Recent activity</h3>
            {dashboard && dashboard.activity.length === 0 && (
              <p className="muted">Nothing yet — activity from your groups will show up here, live.</p>
            )}
            {dashboard?.activity.slice(0, 10).map((a) => (
              <div className="row small" key={a.id}>
                <span><strong>{a.actor_name ?? 'Someone'}</strong> {a.message} <span className="muted">· {a.group_name}</span></span>
              </div>
            ))}
          </div>
        </aside>

        <section className="detail">
          {detail ? (
            <GroupView key={detail.group.id} detail={detail} user={user} refresh={refresh} onError={setError} />
          ) : (
            <div className="card empty">
              <h2>Pick a group</h2>
              <p className="muted">Select a group to see balances, the fewest payments needed to settle up, and every expense. Changes from other members appear here live.</p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function AuthScreen({ onAuth }: { onAuth: (u: User) => Promise<void> }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('demo@settleup.dev');
  const [password, setPassword] = useState('demo1234');
  const [error, setError] = useState('');

  const submit = async () => {
    try {
      const { token, user } = mode === 'login'
        ? await api.login(email, password)
        : await api.register(name, email, password);
      setToken(token);
      await onAuth(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'something went wrong');
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="brand big"><span className="logo">S</span> SettleUp</div>
        <p className="muted">Split group expenses and settle up in the fewest possible payments.</p>
        {mode === 'register' && <input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />}
        <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input placeholder="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()} />
        {error && <div className="error">{error}</div>}
        <button className="primary" onClick={submit}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        <button className="demo-btn" onClick={async () => {
          try {
            const { token, user } = await api.login('demo@settleup.dev', 'demo1234');
            setToken(token);
            await onAuth(user);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'demo login failed');
          }
        }}>
          ▶ Try the live demo — one click, no sign-up
        </button>
        <button className="ghost" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'New here? Create an account' : 'Already have an account? Log in'}
        </button>
      </div>
    </div>
  );
}

function CreateGroup({ onDone, onError }: { onDone: () => Promise<void>; onError: (m: string) => void }) {
  const [name, setName] = useState('');
  return (
    <form className="inline-form" onSubmit={async (e) => {
      e.preventDefault();
      if (!name.trim()) return;
      try { await api.createGroup(name.trim(), ''); setName(''); await onDone(); }
      catch (err) { onError(err instanceof Error ? err.message : 'failed'); }
    }}>
      <input placeholder="New group name" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="primary" type="submit">Add</button>
    </form>
  );
}

function GroupView({ detail, user, refresh, onError }: {
  detail: GroupDetail; user: User; refresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('Food');
  const [paidBy, setPaidBy] = useState(user.id);
  const [splitType, setSplitType] = useState<'equal' | 'custom'>('equal');
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [filter, setFilter] = useState('');

  const wrap = async (fn: () => Promise<unknown>) => {
    try { await fn(); await refresh(); }
    catch (err) { onError(err instanceof Error ? err.message : 'failed'); }
  };

  const addExpense = () => wrap(async () => {
    const amountCents = Math.round(parseFloat(amount) * 100);
    const payload: Record<string, unknown> = {
      description, category, amountCents, paidBy, splitType,
    };
    if (splitType === 'custom') {
      payload.splits = detail.members
        .map((m) => ({ userId: m.id, amountCents: Math.round(parseFloat(custom[m.id] || '0') * 100) }))
        .filter((s) => s.amountCents > 0);
    }
    await api.addExpense(detail.group.id, payload);
    setDescription(''); setAmount(''); setCustom({});
  });

  const expenses = detail.expenses.filter((e) =>
    `${e.description} ${e.category}`.toLowerCase().includes(filter.toLowerCase()));

  const amountValue = parseFloat(amount);
  const amountValid = Number.isFinite(amountValue) && amountValue > 0;
  const customTotal = detail.members.reduce(
    (sum, m) => sum + (parseFloat(custom[m.id] || '0') || 0), 0);
  const customValid = splitType === 'equal'
    || (amountValid && Math.abs(customTotal - amountValue) < 0.005);
  const expenseValid = description.trim().length > 0 && amountValid && customValid;

  return (
    <>
      <div className="card">
        <h2>{detail.group.name}</h2>
        <p className="muted">{detail.group.description} · {detail.members.map((m) => m.name).join(', ')}</p>
        <div className="balances">
          {detail.balances.map((b) => (
            <div className="balance" key={b.userId}>
              <span>{b.name}{b.userId === user.id ? ' (you)' : ''}</span>
              <strong className={b.netCents > 0 ? 'pos' : b.netCents < 0 ? 'neg' : ''}>
                {b.netCents === 0 ? 'settled' : `${b.netCents > 0 ? '+' : '−'}${inr(Math.abs(b.netCents))}`}
              </strong>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Settle up — fewest payments</h3>
        {detail.transfers.length === 0 && <p className="muted">Everyone is settled. 🎉</p>}
        {detail.transfers.map((t, i) => (
          <div className="row" key={i}>
            <span><strong>{t.fromName}</strong> pays <strong>{t.toName}</strong></span>
            <span className="row-actions">
              <strong>{inr(t.amountCents)}</strong>
              <button className="primary small-btn" onClick={() => wrap(() => api.settle(detail.group.id, t.fromUserId, t.toUserId, t.amountCents))}>
                Mark paid
              </button>
            </span>
          </div>
        ))}
        <p className="muted small">Computed with a greedy debt-simplification pass over net balances — at most members−1 transfers.</p>
      </div>

      <div className="card">
        <h3>Add expense</h3>
        <div className="form-grid">
          <input placeholder="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
          <input placeholder="Amount (₹)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
          <select value={paidBy} onChange={(e) => setPaidBy(Number(e.target.value))}>
            {detail.members.map((m) => <option key={m.id} value={m.id}>Paid by {m.name}</option>)}
          </select>
          <select value={splitType} onChange={(e) => setSplitType(e.target.value as 'equal' | 'custom')}>
            <option value="equal">Split equally</option>
            <option value="custom">Custom amounts</option>
          </select>
          <button className="primary" onClick={addExpense} disabled={!expenseValid}>Add expense</button>
        </div>
        {amount && !amountValid && (
          <p className="muted small" style={{ marginTop: 8 }}>Enter an amount greater than ₹0.</p>
        )}
        {splitType === 'custom' && (
          <>
            <div className="form-grid" style={{ marginTop: 10 }}>
              {detail.members.map((m) => (
                <label key={m.id} className="custom-share">
                  {m.name}
                  <input placeholder="₹ share" inputMode="decimal" value={custom[m.id] ?? ''}
                    onChange={(e) => setCustom({ ...custom, [m.id]: e.target.value })} />
                </label>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              Shares add up to {inr(Math.round(customTotal * 100))}
              {amountValid && !customValid
                ? ` — they must match the ${inr(Math.round(amountValue * 100))} total.`
                : amountValid ? ' — matches the total. ✓' : '.'}
            </p>
          </>
        )}
      </div>

      <div className="card">
        <div className="row">
          <h3>Expenses</h3>
          <input className="filter" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        {expenses.map((e) => (
          <div className="row" key={e.id}>
            <span>
              <strong>{e.description}</strong> <span className="chip">{e.category}</span>
              <small className="muted block">paid by {e.paid_by_name} · {e.split_type} split · {e.created_at.slice(0, 10)}</small>
            </span>
            <span className="row-actions">
              <strong>{inr(e.amount_cents)}</strong>
              <button className="ghost" title="Delete expense" onClick={() => wrap(() => api.deleteExpense(detail.group.id, e.id))}>✕</button>
            </span>
          </div>
        ))}
        {expenses.length === 0 && <p className="muted">No expenses match.</p>}
      </div>

      <div className="card">
        <h3>Add member</h3>
        <form className="inline-form" onSubmit={(e) => {
          e.preventDefault();
          wrap(async () => { await api.addMember(detail.group.id, memberName, memberEmail); setMemberName(''); setMemberEmail(''); });
        }}>
          <input placeholder="Name" value={memberName} onChange={(e) => setMemberName(e.target.value)} />
          <input placeholder="Email" value={memberEmail} onChange={(e) => setMemberEmail(e.target.value)} />
          <button className="primary" type="submit">Add</button>
        </form>
        {detail.settlements.length > 0 && (
          <>
            <h3 style={{ marginTop: 18 }}>Settlements</h3>
            {detail.settlements.map((s) => (
              <div className="row small" key={s.id}>
                <span>{s.from_name} paid {s.to_name}</span><strong>{inr(s.amount_cents)}</strong>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}
