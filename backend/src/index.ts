import { openDb } from './db';
import { createApp } from './app';
import { seedIfEmpty, DEMO_EMAIL, DEMO_PASSWORD } from './seed';

const port = Number(process.env.PORT ?? 4000);
const dbPath = process.env.DB_PATH ?? 'data/settleup.db';

const db = openDb(dbPath);
if (seedIfEmpty(db)) {
  console.log(`Seeded demo data. Login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
}
const { server } = createApp(db);
server.listen(port, () => console.log(`SettleUp API listening on http://localhost:${port}`));
