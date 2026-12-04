// Opens the local SQLite database file and makes sure the tables exist.
// Uses SQLite built into Node.js, so there is nothing extra to install.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const projectRoot = join(import.meta.dirname, "..");
// LASER_DB lets a test point at a throw-away copy instead of the real file.
export const DB_PATH = process.env.LASER_DB ?? join(projectRoot, "data", "laser.db");

export function openDb(): DatabaseSync {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(readFileSync(join(projectRoot, "db", "schema.sql"), "utf8"));
  return db;
}

// Opens the database so it can only be read, never changed. Used by the MCP server,
// so the AI physically cannot write anything through it.
export function openDbReadOnly(): DatabaseSync {
  return new DatabaseSync(DB_PATH, { readOnly: true });
}

// Turns any timestamp the machine sends into one UTC format: 2021-03-09T10:30:03.000Z
export function toUtc(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) throw new Error(`Cannot read timestamp: ${timestamp}`);
  return d.toISOString();
}
