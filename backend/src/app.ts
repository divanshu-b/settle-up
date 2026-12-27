import cors from 'cors';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer, type Server as HttpServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import type { Db } from './db';
import { hashPassword, requireAuth, signToken, verifyPassword } from './auth';
import {
  computeBalances,
  simplifyDebts,
  splitEqually,
  validateCustomSplit,
  type SplitShare,
} from './money';

interface UserRow { id: number; name: string; email: string; password_hash: string | null }
interface GroupRow { id: number; name: string; description: string; created_by: number; created_at: string }

export interface CreatedApp {
  app: express.Express;
  server: HttpServer;
  io: SocketServer;
}

export function createApp(db: Db): CreatedApp {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const server = createServer(app);
  const io = new SocketServer(server, { cors: { origin: '*' } });
  io.on('connection', (socket) => {
    socket.on('join-group', (groupId: number) => socket.join(`group:${groupId}`));
  });

  const emitActivity = (groupId: number, kind: string, message: string) => {
    io.to(`group:${groupId}`).emit('activity', { groupId, kind, message, at: new Date().toISOString() });
    io.emit('activity', { groupId, kind, message, at: new Date().toISOString() });
  };

  const logActivity = (groupId: number | null, actorId: number, kind: string, message: string) => {
    db.prepare('INSERT INTO activity (group_id, actor_id, kind, message) VALUES (?, ?, ?, ?)')
      .run(groupId, actorId, kind, message);
    if (groupId !== null) emitActivity(groupId, kind, message);
  };

  const bad = (res: Response, message: string, status = 400) => res.status(status).json({ error: message });

  const memberIds = (groupId: number): number[] =>
    (db.prepare('SELECT user_id FROM group_members WHERE group_id = ? ORDER BY user_id').all(groupId) as { user_id: number }[])
      .map((r) => r.user_id);

  const isMember = (groupId: number, userId: number): boolean =>
    Boolean(db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId));

  const requireMembership = (req: Request, res: Response): number | null => {
    const groupId = Number(req.params.id);
    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as GroupRow | undefined;
    if (!group) { bad(res, 'group not found', 404); return null; }
    if (!isMember(groupId, req.user!.id)) { bad(res, 'not a member of this group', 403); return null; }
    return groupId;
  };

  const groupBalances = (groupId: number) => {
    const members = memberIds(groupId);
    const expenses = (db.prepare('SELECT id, paid_by, amount_cents FROM expenses WHERE group_id = ?').all(groupId) as
      { id: number; paid_by: number; amount_cents: number }[]).map((e) => ({
      paidBy: e.paid_by,
      amountCents: e.amount_cents,
      splits: (db.prepare('SELECT user_id, amount_cents FROM expense_splits WHERE expense_id = ?').all(e.id) as
        { user_id: number; amount_cents: number }[]).map((s) => ({ userId: s.user_id, amountCents: s.amount_cents })),
    }));
    const settlements = (db.prepare(
      'SELECT from_user_id, to_user_id, amount_cents FROM settlements WHERE group_id = ?',
    ).all(groupId) as { from_user_id: number; to_user_id: number; amount_cents: number }[])
      .map((s) => ({ fromUserId: s.from_user_id, toUserId: s.to_user_id, amountCents: s.amount_cents }));
    const balances = computeBalances(members, expenses, settlements);
    return { balances, transfers: simplifyDebts(balances) };
  };

  // ---------- Auth ----------
  app.post('/api/auth/register', (req, res) => {
    const { name, email, password } = req.body ?? {};
    if (!name || !email || !password || String(password).length < 6) {
      return bad(res, 'name, email and a password of 6+ characters are required');
    }
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(String(email).toLowerCase());
    if (existing) return bad(res, 'email already registered', 409);
    const id = Number(db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
      .run(String(name), String(email).toLowerCase(), hashPassword(String(password))).lastInsertRowid);
    const user = { id, name: String(name), email: String(email).toLowerCase() };
    return res.status(201).json({ token: signToken(user), user });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body ?? {};
    const row = db.prepare('SELECT * FROM users WHERE email = ?')
      .get(String(email ?? '').toLowerCase()) as UserRow | undefined;
    if (!row || !verifyPassword(String(password ?? ''), row.password_hash)) {
      return bad(res, 'invalid email or password', 401);
    }
    const user = { id: row.id, name: row.name, email: row.email };
    return res.json({ token: signToken(user), user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // ---------- Dashboard ----------
  app.get('/api/dashboard', requireAuth, (req, res) => {
    const userId = req.user!.id;
    const groups = db.prepare(
      `SELECT g.* FROM groups g JOIN group_members m ON m.group_id = g.id
       WHERE m.user_id = ? ORDER BY g.created_at DESC`,
    ).all(userId) as unknown as GroupRow[];

    let youOweCents = 0;
    let youAreOwedCents = 0;
    const groupSummaries = groups.map((g) => {
      const { balances } = groupBalances(g.id);
      const mine = balances.find((b) => b.userId === userId)?.netCents ?? 0;
      if (mine > 0) youAreOwedCents += mine; else youOweCents += -mine;
      const total = db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS t, COUNT(*) AS c FROM expenses WHERE group_id = ?')
        .get(g.id) as { t: number; c: number };
      return {
        id: g.id, name: g.name, description: g.description, createdAt: g.created_at,
        memberCount: memberIds(g.id).length,
        totalSpentCents: total.t, expenseCount: total.c, yourBalanceCents: mine,
      };
    });

    const monthly = db.prepare(
      `SELECT strftime('%Y-%m', e.created_at) AS month, SUM(e.amount_cents) AS total_cents
       FROM expenses e JOIN group_members m ON m.group_id = e.group_id AND m.user_id = ?
       GROUP BY month ORDER BY month DESC LIMIT 6`,
    ).all(userId) as { month: string; total_cents: number }[];

    const categories = db.prepare(
      `SELECT e.category, SUM(e.amount_cents) AS total_cents
       FROM expenses e JOIN group_members m ON m.group_id = e.group_id AND m.user_id = ?
       GROUP BY e.category ORDER BY total_cents DESC`,
    ).all(userId) as { category: string; total_cents: number }[];

    const activity = db.prepare(
      `SELECT a.id, a.group_id, a.kind, a.message, a.created_at, u.name AS actor_name, g.name AS group_name
       FROM activity a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN groups g ON g.id = a.group_id
       JOIN group_members m ON m.group_id = a.group_id AND m.user_id = ?
       ORDER BY a.id DESC LIMIT 20`,
    ).all(userId);

    res.json({
      youOweCents, youAreOwedCents, netCents: youAreOwedCents - youOweCents,
      groups: groupSummaries,
      monthly: monthly.reverse().map((m) => ({ month: m.month, totalCents: m.total_cents })),
      categories: categories.map((c) => ({ category: c.category, totalCents: c.total_cents })),
      activity,
    });
  });

  // ---------- Groups ----------
  app.post('/api/groups', requireAuth, (req, res) => {
    const { name, description } = req.body ?? {};
    if (!name) return bad(res, 'group name is required');
    const id = Number(db.prepare('INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)')
      .run(String(name), String(description ?? ''), req.user!.id).lastInsertRowid);
    db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(id, req.user!.id);
    logActivity(id, req.user!.id, 'group_created', `created the group "${name}"`);
    return res.status(201).json({ id, name, description: description ?? '' });
  });

  app.get('/api/groups/:id', requireAuth, (req, res) => {
    const groupId = requireMembership(req, res);
    if (groupId === null) return;
    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as unknown as GroupRow;
    const members = db.prepare(
      `SELECT u.id, u.name, u.email FROM users u JOIN group_members m ON m.user_id = u.id
       WHERE m.group_id = ? ORDER BY u.name`,
    ).all(groupId);
    const expenses = (db.prepare(
      `SELECT e.*, u.name AS paid_by_name FROM expenses e JOIN users u ON u.id = e.paid_by
       WHERE e.group_id = ? ORDER BY e.created_at DESC, e.id DESC`,
    ).all(groupId) as Record<string, unknown>[]).map((e) => ({
      ...e,
      splits: db.prepare(
        `SELECT s.user_id, s.amount_cents, u.name FROM expense_splits s JOIN users u ON u.id = s.user_id
         WHERE s.expense_id = ?`,
      ).all(e.id as number),
    }));
    const settlements = db.prepare(
      `SELECT s.*, f.name AS from_name, t.name AS to_name FROM settlements s
       JOIN users f ON f.id = s.from_user_id JOIN users t ON t.id = s.to_user_id
       WHERE s.group_id = ? ORDER BY s.id DESC`,
    ).all(groupId);
    const activity = db.prepare(
      `SELECT a.*, u.name AS actor_name FROM activity a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.group_id = ? ORDER BY a.id DESC LIMIT 30`,
    ).all(groupId);
    const { balances, transfers } = groupBalances(groupId);
    const nameOf = new Map((members as { id: number; name: string }[]).map((m) => [m.id, m.name]));
    res.json({
      group: { id: group.id, name: group.name, description: group.description, createdAt: group.created_at },
      members,
      expenses,
      settlements,
      activity,
      balances: balances.map((b) => ({ ...b, name: nameOf.get(b.userId) ?? 'Unknown' })),
      transfers: transfers.map((t) => ({
        ...t, fromName: nameOf.get(t.fromUserId) ?? 'Unknown', toName: nameOf.get(t.toUserId) ?? 'Unknown',
      })),
    });
  });

  app.post('/api/groups/:id/members', requireAuth, (req, res) => {
    const groupId = requireMembership(req, res);
    if (groupId === null) return;
    const { name, email } = req.body ?? {};
    if (!email) return bad(res, 'member email is required');
    let user = db.prepare('SELECT * FROM users WHERE email = ?')
      .get(String(email).toLowerCase()) as UserRow | undefined;
    if (!user) {
      if (!name) return bad(res, 'name is required for a new member');
      const id = Number(db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, NULL)')
        .run(String(name), String(email).toLowerCase()).lastInsertRowid);
      user = { id, name: String(name), email: String(email).toLowerCase(), password_hash: null };
    }
    if (isMember(groupId, user.id)) return bad(res, 'already a member', 409);
    db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(groupId, user.id);
    logActivity(groupId, req.user!.id, 'member_added', `added ${user.name} to the group`);
    return res.status(201).json({ id: user.id, name: user.name, email: user.email });
  });

  // ---------- Expenses ----------
  app.post('/api/groups/:id/expenses', requireAuth, (req, res) => {
    const groupId = requireMembership(req, res);
    if (groupId === null) return;
    const { description, category, amountCents, paidBy, splitType, memberIds: splitMembers, splits } = req.body ?? {};
    if (!description || !Number.isInteger(amountCents) || amountCents <= 0) {
      return bad(res, 'description and a positive integer amountCents are required');
    }
    const members = memberIds(groupId);
    const payer = Number(paidBy ?? req.user!.id);
    if (!members.includes(payer)) return bad(res, 'payer must be a group member');

    let shares: SplitShare[];
    try {
      if (splitType === 'custom') {
        shares = validateCustomSplit(amountCents, (splits ?? []) as SplitShare[]);
      } else {
        const ids: number[] = Array.isArray(splitMembers) && splitMembers.length > 0 ? splitMembers : members;
        shares = splitEqually(amountCents, ids);
      }
    } catch (err) {
      return bad(res, err instanceof Error ? err.message : 'invalid split');
    }
    if (shares.some((s) => !members.includes(s.userId))) {
      return bad(res, 'every split member must belong to the group');
    }

    const expenseId = Number(db.prepare(
      `INSERT INTO expenses (group_id, description, category, amount_cents, paid_by, split_type, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(groupId, String(description), String(category ?? 'General'), amountCents, payer,
      splitType === 'custom' ? 'custom' : 'equal', req.user!.id).lastInsertRowid);
    const insertSplit = db.prepare('INSERT INTO expense_splits (expense_id, user_id, amount_cents) VALUES (?, ?, ?)');
    for (const share of shares) insertSplit.run(expenseId, share.userId, share.amountCents);
    logActivity(groupId, req.user!.id, 'expense_added', `added "${description}"`);
    return res.status(201).json({ id: expenseId, splits: shares });
  });

  app.delete('/api/groups/:id/expenses/:expenseId', requireAuth, (req, res) => {
    const groupId = requireMembership(req, res);
    if (groupId === null) return;
    const expense = db.prepare('SELECT * FROM expenses WHERE id = ? AND group_id = ?')
      .get(Number(req.params.expenseId), groupId) as { description: string } | undefined;
    if (!expense) return bad(res, 'expense not found', 404);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(Number(req.params.expenseId));
    logActivity(groupId, req.user!.id, 'expense_deleted', `deleted "${expense.description}"`);
    return res.status(204).send();
  });

  app.get('/api/expenses/search', requireAuth, (req, res) => {
    const q = `%${String(req.query.q ?? '')}%`;
    const rows = db.prepare(
      `SELECT e.*, g.name AS group_name, u.name AS paid_by_name FROM expenses e
       JOIN groups g ON g.id = e.group_id
       JOIN users u ON u.id = e.paid_by
       JOIN group_members m ON m.group_id = e.group_id AND m.user_id = ?
       WHERE e.description LIKE ? OR e.category LIKE ?
       ORDER BY e.created_at DESC LIMIT 50`,
    ).all(req.user!.id, q, q);
    res.json({ expenses: rows });
  });

  // ---------- Settlements ----------
  app.post('/api/groups/:id/settlements', requireAuth, (req, res) => {
    const groupId = requireMembership(req, res);
    if (groupId === null) return;
    const { fromUserId, toUserId, amountCents } = req.body ?? {};
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return bad(res, 'a positive integer amountCents is required');
    }
    const members = memberIds(groupId);
    if (!members.includes(Number(fromUserId)) || !members.includes(Number(toUserId))) {
      return bad(res, 'both people must be group members');
    }
    if (Number(fromUserId) === Number(toUserId)) return bad(res, 'cannot settle with yourself');
    const id = Number(db.prepare(
      'INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_cents) VALUES (?, ?, ?, ?)',
    ).run(groupId, Number(fromUserId), Number(toUserId), amountCents).lastInsertRowid);
    logActivity(groupId, req.user!.id, 'settlement', 'recorded a settlement payment');
    return res.status(201).json({ id });
  });

  // Production single-port mode: serve the built frontend (if present)
  // from the same Express app, with SPA fallback for client-side routes.
  const staticCandidates = [
    process.env.FRONTEND_DIST,
    path.resolve(__dirname, '../../frontend/dist'),
    path.resolve(process.cwd(), 'frontend/dist'),
  ].filter(Boolean) as string[];
  const staticDir = staticCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
  if (staticDir) {
    app.use(express.static(staticDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
      return res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  return { app, server, io };
}
