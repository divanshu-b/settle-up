import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { createApp } from '../src/app';
import { seedIfEmpty, DEMO_EMAIL, DEMO_PASSWORD } from '../src/seed';

const db = openDb(':memory:');
seedIfEmpty(db);
const { app } = createApp(db);
let token = '';
let groupId = 0;

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ email: DEMO_EMAIL, password: DEMO_PASSWORD });
  expect(res.status).toBe(200);
  token = res.body.token;
  const dash = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
  groupId = dash.body.groups[0].id;
});

describe('auth', () => {
  it('rejects wrong passwords', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: DEMO_EMAIL, password: 'wrong-pass' });
    expect(res.status).toBe(401);
  });
  it('rejects unauthenticated requests', async () => {
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
    expect((await request(app).get('/api/dashboard').set('Authorization', 'Bearer junk')).status).toBe(401);
  });
  it('registers a new user and returns a working token', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ name: 'Test User', email: 'test@example.com', password: 'secret1' });
    expect(res.status).toBe(201);
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${res.body.token}`);
    expect(me.body.user.email).toBe('test@example.com');
  });
  it('rejects duplicate registration', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ name: 'Copy', email: DEMO_EMAIL, password: 'secret1' });
    expect(res.status).toBe(409);
  });
});

describe('dashboard + groups', () => {
  it('returns seeded groups, totals and activity', async () => {
    const res = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.groups.length).toBeGreaterThanOrEqual(2);
    expect(res.body.netCents).toBe(res.body.youAreOwedCents - res.body.youOweCents);
    expect(res.body.activity.length).toBeGreaterThan(0);
    expect(res.body.categories.length).toBeGreaterThan(0);
  });

  it('group detail balances sum to zero with simplified transfers', async () => {
    const res = await request(app).get(`/api/groups/${groupId}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const sum = res.body.balances.reduce((s: number, b: { netCents: number }) => s + b.netCents, 0);
    expect(sum).toBe(0);
    expect(res.body.transfers.length).toBeLessThanOrEqual(res.body.members.length - 1);
    expect(res.body.expenses.length).toBeGreaterThan(0);
  });

  it('creates a group, adds a member and an equal-split expense', async () => {
    const created = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Weekend Hike', description: 'test' });
    expect(created.status).toBe(201);
    const gid = created.body.id;
    const member = await request(app).post(`/api/groups/${gid}/members`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Kavya Rao', email: 'kavya@example.com' });
    expect(member.status).toBe(201);

    const expense = await request(app).post(`/api/groups/${gid}/expenses`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'Cab to trailhead', category: 'Transport', amountCents: 100001, splitType: 'equal' });
    expect(expense.status).toBe(201);
    expect(expense.body.splits.reduce((s: number, x: { amountCents: number }) => s + x.amountCents, 0)).toBe(100001);

    const detail = await request(app).get(`/api/groups/${gid}`).set('Authorization', `Bearer ${token}`);
    // The other member owes roughly half; one transfer settles it.
    expect(detail.body.transfers).toHaveLength(1);
    expect(detail.body.transfers[0].fromName).toBe('Kavya Rao');

    const settle = await request(app).post(`/api/groups/${gid}/settlements`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        fromUserId: detail.body.transfers[0].fromUserId,
        toUserId: detail.body.transfers[0].toUserId,
        amountCents: detail.body.transfers[0].amountCents,
      });
    expect(settle.status).toBe(201);
    const after = await request(app).get(`/api/groups/${gid}`).set('Authorization', `Bearer ${token}`);
    expect(after.body.transfers).toEqual([]);
    expect(after.body.balances.every((b: { netCents: number }) => b.netCents === 0)).toBe(true);
  });

  it('validates custom splits', async () => {
    const detail = await request(app).get(`/api/groups/${groupId}`).set('Authorization', `Bearer ${token}`);
    const [a, b] = detail.body.members;
    const badRes = await request(app).post(`/api/groups/${groupId}/expenses`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        description: 'Bad split', amountCents: 1000, splitType: 'custom',
        splits: [{ userId: a.id, amountCents: 600 }, { userId: b.id, amountCents: 300 }],
      });
    expect(badRes.status).toBe(400);
    const goodRes = await request(app).post(`/api/groups/${groupId}/expenses`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        description: 'Custom split dinner', amountCents: 1000, splitType: 'custom',
        splits: [{ userId: a.id, amountCents: 700 }, { userId: b.id, amountCents: 300 }],
      });
    expect(goodRes.status).toBe(201);
  });

  it('searches expenses across my groups', async () => {
    const res = await request(app).get('/api/expenses/search?q=dinner').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.expenses.length).toBeGreaterThan(0);
  });

  it('forbids non-members from viewing a group', async () => {
    const reg = await request(app).post('/api/auth/register')
      .send({ name: 'Outsider', email: 'outsider@example.com', password: 'secret1' });
    const res = await request(app).get(`/api/groups/${groupId}`)
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(res.status).toBe(403);
  });
});
