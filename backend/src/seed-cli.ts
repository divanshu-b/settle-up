import { openDb } from './db';
import { seedIfEmpty, DEMO_EMAIL, DEMO_PASSWORD } from './seed';

const db = openDb(process.env.DB_PATH ?? 'data/settleup.db');
console.log(seedIfEmpty(db) ? `Seeded. Demo login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}` : 'Database already has data; nothing seeded.');
