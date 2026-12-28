export interface User { id: number; name: string; email: string }

export interface GroupSummary {
  id: number; name: string; description: string; memberCount: number;
  totalSpentCents: number; expenseCount: number; yourBalanceCents: number;
}

export interface ActivityItem {
  id: number; group_id: number; kind: string; message: string;
  created_at: string; actor_name: string | null; group_name?: string;
}

export interface Dashboard {
  youOweCents: number; youAreOwedCents: number; netCents: number;
  groups: GroupSummary[];
  monthly: { month: string; totalCents: number }[];
  categories: { category: string; totalCents: number }[];
  activity: ActivityItem[];
}

export interface Member { id: number; name: string; email: string }
export interface Expense {
  id: number; description: string; category: string; amount_cents: number;
  paid_by: number; paid_by_name: string; split_type: string; created_at: string;
  splits: { user_id: number; amount_cents: number; name: string }[];
}
export interface GroupDetail {
  group: { id: number; name: string; description: string };
  members: Member[];
  expenses: Expense[];
  settlements: { id: number; from_name: string; to_name: string; amount_cents: number; created_at: string }[];
  activity: ActivityItem[];
  balances: { userId: number; name: string; netCents: number }[];
  transfers: { fromUserId: number; toUserId: number; fromName: string; toName: string; amountCents: number }[];
}

const TOKEN_KEY = 'settleup-token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) =>
  t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `request failed (${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : (res.json() as Promise<T>);
}

export const api = {
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (name: string, email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) }),
  me: () => request<{ user: User }>('/api/auth/me'),
  dashboard: () => request<Dashboard>('/api/dashboard'),
  group: (id: number) => request<GroupDetail>(`/api/groups/${id}`),
  createGroup: (name: string, description: string) =>
    request<{ id: number }>('/api/groups', { method: 'POST', body: JSON.stringify({ name, description }) }),
  addMember: (groupId: number, name: string, email: string) =>
    request<Member>(`/api/groups/${groupId}/members`, { method: 'POST', body: JSON.stringify({ name, email }) }),
  addExpense: (groupId: number, payload: unknown) =>
    request(`/api/groups/${groupId}/expenses`, { method: 'POST', body: JSON.stringify(payload) }),
  deleteExpense: (groupId: number, expenseId: number) =>
    request(`/api/groups/${groupId}/expenses/${expenseId}`, { method: 'DELETE' }),
  settle: (groupId: number, fromUserId: number, toUserId: number, amountCents: number) =>
    request(`/api/groups/${groupId}/settlements`, {
      method: 'POST', body: JSON.stringify({ fromUserId, toUserId, amountCents }),
    }),
  search: (q: string) =>
    request<{ expenses: (Expense & { group_name: string })[] }>(`/api/expenses/search?q=${encodeURIComponent(q)}`),
};

export const inr = (cents: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: cents % 100 === 0 ? 0 : 2 })
    .format(cents / 100);
