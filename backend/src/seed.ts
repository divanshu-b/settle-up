import type { Db } from './db';
import { hashPassword } from './auth';
import { splitEqually } from './money';

export const DEMO_EMAIL = 'demo@settleup.dev';
export const DEMO_PASSWORD = 'demo1234';

/** Seed a demo account with two groups so the app is explorable instantly. Idempotent. */
export function seedIfEmpty(db: Db): boolean {
  const row = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  if (row.c > 0) return false;

  const insertUser = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)');
  const demo = Number(insertUser.run('Divanshu Bansal', DEMO_EMAIL, hashPassword(DEMO_PASSWORD)).lastInsertRowid);
  const priya = Number(insertUser.run('Priya Sharma', 'priya@example.com', hashPassword('priya1234')).lastInsertRowid);
  const arjun = Number(insertUser.run('Arjun Mehta', 'arjun@example.com', hashPassword('arjun1234')).lastInsertRowid);
  const meera = Number(insertUser.run('Meera Nair', 'meera@example.com', hashPassword('meera1234')).lastInsertRowid);

  const insertGroup = db.prepare('INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)');
  const goa = Number(insertGroup.run('Goa Trip', 'Beach weekend with friends', demo).lastInsertRowid);
  const flat = Number(insertGroup.run('Flatmates', 'Shared home expenses', demo).lastInsertRowid);

  const addMember = db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)');
  for (const id of [demo, priya, arjun, meera]) addMember.run(goa, id);
  for (const id of [demo, priya, arjun]) addMember.run(flat, id);

  const insertExpense = db.prepare(
    `INSERT INTO expenses (group_id, description, category, amount_cents, paid_by, split_type, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'equal', ?, datetime('now', ?))`,
  );
  const insertSplit = db.prepare(
    'INSERT INTO expense_splits (expense_id, user_id, amount_cents) VALUES (?, ?, ?)',
  );
  const insertActivity = db.prepare(
    'INSERT INTO activity (group_id, actor_id, kind, message) VALUES (?, ?, ?, ?)',
  );

  const expense = (
    groupId: number, description: string, category: string, rupees: number,
    paidBy: number, memberIds: number[], daysAgo: number,
  ) => {
    const amountCents = Math.round(rupees * 100);
    const id = Number(
      insertExpense.run(groupId, description, category, amountCents, paidBy, paidBy, `-${daysAgo} days`).lastInsertRowid,
    );
    for (const share of splitEqually(amountCents, memberIds)) {
      insertSplit.run(id, share.userId, share.amountCents);
    }
    insertActivity.run(groupId, paidBy, 'expense_added', `added "${description}"`);
  };

  expense(goa, 'Beach shack dinner', 'Food', 4800, demo, [demo, priya, arjun, meera], 6);
  expense(goa, 'Scooter rentals', 'Transport', 3600, priya, [demo, priya, arjun, meera], 5);
  expense(goa, 'Villa booking (2 nights)', 'Stay', 16000, arjun, [demo, priya, arjun, meera], 5);
  expense(goa, 'Groceries & drinks', 'Food', 2750, meera, [demo, priya, arjun, meera], 4);
  expense(flat, 'Monthly groceries', 'Groceries', 6200, demo, [demo, priya, arjun], 3);
  expense(flat, 'Electricity bill', 'Utilities', 1890, priya, [demo, priya, arjun], 2);
  expense(flat, 'Broadband', 'Utilities', 1199, arjun, [demo, priya, arjun], 1);
  expense(flat, 'House help', 'Home', 4500, demo, [demo, priya, arjun], 0);

  // One partial settlement so balances are not just raw expense splits.
  db.prepare('INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_cents) VALUES (?, ?, ?, ?)')
    .run(goa, meera, arjun, 200000);
  insertActivity.run(goa, meera, 'settlement', 'recorded a settlement payment');
  insertActivity.run(goa, demo, 'group_created', 'created the group "Goa Trip"');
  insertActivity.run(flat, demo, 'group_created', 'created the group "Flatmates"');

  return true;
}
