import "../cli/env";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { openDatabase } from "./d1";
import { migrate } from "./migrate";

const path = process.env.LOCAL_DB ?? "data/a2e-results.sqlite3";
mkdirSync(dirname(path), { recursive: true });
const applied = migrate(openDatabase(path));
console.log(applied.length ? `applied ${applied.join(", ")}` : "up to date");
