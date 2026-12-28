import { describe, expect, it } from 'vitest';
import { computeBalances, simplifyDebts, splitEqually, validateCustomSplit } from '../src/money';

describe('splitEqually', () => {
  it('splits evenly when divisible', () => {
    expect(splitEqually(10000, [1, 2, 3, 4]).map((s) => s.amountCents)).toEqual([2500, 2500, 2500, 2500]);
  });
  it('distributes the remainder cent-by-cent and sums exactly', () => {
    const shares = splitEqually(10001, [1, 2, 3]);
    expect(shares.map((s) => s.amountCents)).toEqual([3334, 3334, 3333]);
    expect(shares.reduce((s, x) => s + x.amountCents, 0)).toBe(10001);
  });
  it('rejects invalid input', () => {
    expect(() => splitEqually(0, [1])).toThrow();
    expect(() => splitEqually(100.5, [1])).toThrow();
    expect(() => splitEqually(100, [])).toThrow();
    expect(() => splitEqually(100, [1, 1])).toThrow();
  });
});

describe('validateCustomSplit', () => {
  it('accepts shares summing to the total', () => {
    expect(validateCustomSplit(1000, [
      { userId: 1, amountCents: 700 }, { userId: 2, amountCents: 300 },
    ])).toHaveLength(2);
  });
  it('rejects shares that do not sum to the total', () => {
    expect(() => validateCustomSplit(1000, [{ userId: 1, amountCents: 999 }])).toThrow(/add up to ₹9.99/);
  });
});

describe('computeBalances + simplifyDebts', () => {
  it('balances sum to zero and simplified transfers settle everyone', () => {
    const expenses = [
      { paidBy: 1, amountCents: 480000, splits: splitEqually(480000, [1, 2, 3, 4]) },
      { paidBy: 2, amountCents: 360000, splits: splitEqually(360000, [1, 2, 3, 4]) },
      { paidBy: 3, amountCents: 1600000, splits: splitEqually(1600000, [1, 2, 3, 4]) },
    ];
    const balances = computeBalances([1, 2, 3, 4], expenses, [
      { fromUserId: 4, toUserId: 3, amountCents: 200000 },
    ]);
    expect(balances.reduce((s, b) => s + b.netCents, 0)).toBe(0);

    const transfers = simplifyDebts(balances);
    // At most n-1 transfers for n non-zero balances.
    expect(transfers.length).toBeLessThanOrEqual(3);
    // Applying the transfers as settlements zeroes every balance.
    const settled = computeBalances([1, 2, 3, 4], expenses, [
      { fromUserId: 4, toUserId: 3, amountCents: 200000 },
      ...transfers,
    ]);
    expect(settled.every((b) => b.netCents === 0)).toBe(true);
  });

  it('collapses a chain A->B->C into a single A->C transfer', () => {
    // A owes B 100, B owes C 100 => net: A -100, B 0, C +100.
    const transfers = simplifyDebts([
      { userId: 1, netCents: -10000 },
      { userId: 2, netCents: 0 },
      { userId: 3, netCents: 10000 },
    ]);
    expect(transfers).toEqual([{ fromUserId: 1, toUserId: 3, amountCents: 10000 }]);
  });

  it('returns no transfers when everyone is settled', () => {
    expect(simplifyDebts([{ userId: 1, netCents: 0 }, { userId: 2, netCents: 0 }])).toEqual([]);
  });

  it('throws when balances do not sum to zero', () => {
    expect(() => simplifyDebts([{ userId: 1, netCents: 500 }])).toThrow(/zero/);
  });
});
