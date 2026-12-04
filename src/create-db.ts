// Creates the empty database file (data/laser.db) from db/schema.sql
// and lists the tables in it. Safe to run again: nothing is deleted.
// Run it with:  npm run db:create
import { openDb, DB_PATH } from "./db.ts";

const db = openDb();
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all() as { name: string }[];

console.log(`Database file: ${DB_PATH}`);
for (const { name } of tables) {
  const columns = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[];
  const rows = (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
  console.log(`  ${name.padEnd(16)} ${String(rows).padStart(4)} rows   columns: ${columns.map((c) => c.name).join(", ")}`);
}
db.close();
