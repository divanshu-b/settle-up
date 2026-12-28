/**
 * Money is handled exclusively in integer minor units (paise/cents) so
 * balances always sum to exactly zero — no floating-point drift.
 */

export interface SplitShare {
  userId: number;
  amountCents: number;
}

export interface Balance {
  userId: number;
  /** Positive: the group owes this person. Negative: they owe the group. */
  netCents: number;
}

export interface Transfer {
  fromUserId: number;
  toUserId: number;
  amountCents: number;
}

/**
 * Split `amountCents` equally among members. The indivisible remainder
 * (at most n-1 cents) is distributed one cent at a time to the first
 * members, so shares always sum back to the exact total.
 */
export function splitEqually(amountCents: number, userIds: number[]): SplitShare[] {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('amount must be greater than zero');
  }
  if (userIds.length === 0) throw new Error('at least one member is required');
  if (new Set(userIds).size !== userIds.length) throw new Error('duplicate member in split');

  const base = Math.floor(amountCents / userIds.length);
  const remainder = amountCents - base * userIds.length;
  return userIds.map((userId, i) => ({
    userId,
    amountCents: base + (i < remainder ? 1 : 0),
  }));
}

/** Validate a custom split: positive integer shares summing to the total. */
export function validateCustomSplit(amountCents: number, shares: SplitShare[]): SplitShare[] {
  if (shares.length === 0) throw new Error('at least one share is required');
  const seen = new Set<number>();
  let sum = 0;
  for (const share of shares) {
    if (!Number.isInteger(share.amountCents) || share.amountCents < 0) {
      throw new Error('each share must be zero or more');
    }
    if (seen.has(share.userId)) throw new Error('duplicate member in split');
    seen.add(share.userId);
    sum += share.amountCents;
  }
  if (sum !== amountCents) {
    throw new Error(`shares add up to ₹${(sum / 100).toFixed(2)} but the expense total is ₹${(amountCents / 100).toFixed(2)}`);
  }
  return shares.filter((s) => s.amountCents > 0);
}

export interface ExpenseRecord {
  paidBy: number;
  amountCents: number;
  splits: SplitShare[];
}

export interface SettlementRecord {
  fromUserId: number;
  toUserId: number;
  amountCents: number;
}

/**
 * Net balance per member: +amount when they pay for the group,
 * -share for their part of each expense, and settlements move money
 * from payer (balance up) to receiver (balance down).
 */
export function computeBalances(
  memberIds: number[],
  expenses: ExpenseRecord[],
  settlements: SettlementRecord[],
): Balance[] {
  const net = new Map<number, number>(memberIds.map((id) => [id, 0]));
  const add = (userId: number, delta: number) => {
    if (!net.has(userId)) net.set(userId, 0);
    net.set(userId, (net.get(userId) ?? 0) + delta);
  };

  for (const expense of expenses) {
    add(expense.paidBy, expense.amountCents);
    for (const share of expense.splits) add(share.userId, -share.amountCents);
  }
  for (const settlement of settlements) {
    add(settlement.fromUserId, settlement.amountCents);
    add(settlement.toUserId, -settlement.amountCents);
  }

  return [...net.entries()]
    .map(([userId, netCents]) => ({ userId, netCents }))
    .sort((a, b) => b.netCents - a.netCents);
}

/**
 * Debt simplification: turn net balances into a small set of transfers
 * that settles everyone. Greedy matching of the largest creditor with
 * the largest debtor settles at least one person per transfer, so the
 * result has at most (non-zero balances - 1) transfers — typically far
 * fewer than pairwise IOUs. Finding the true minimum is NP-hard in
 * general (subset-sum), and greedy is what production splitters use.
 */
export function simplifyDebts(balances: Balance[]): Transfer[] {
  const creditors = balances
    .filter((b) => b.netCents > 0)
    .map((b) => ({ ...b }))
    .sort((a, b) => b.netCents - a.netCents);
  const debtors = balances
    .filter((b) => b.netCents < 0)
    .map((b) => ({ userId: b.userId, netCents: -b.netCents }))
    .sort((a, b) => b.netCents - a.netCents);

  const totalCredit = creditors.reduce((s, c) => s + c.netCents, 0);
  const totalDebt = debtors.reduce((s, d) => s + d.netCents, 0);
  if (totalCredit !== totalDebt) {
    throw new Error(`balances do not sum to zero (credit ${totalCredit}, debt ${totalDebt})`);
  }

  const transfers: Transfer[] = [];
  let ci = 0;
  let di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const amount = Math.min(creditors[ci].netCents, debtors[di].netCents);
    if (amount > 0) {
      transfers.push({
        fromUserId: debtors[di].userId,
        toUserId: creditors[ci].userId,
        amountCents: amount,
      });
    }
    creditors[ci].netCents -= amount;
    debtors[di].netCents -= amount;
    if (creditors[ci].netCents === 0) ci += 1;
    if (debtors[di].netCents === 0) di += 1;
  }
  return transfers;
}
