import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [captureFile, output] = process.argv.slice(2);
assert.ok(captureFile && output, "Expected the reviewed capture migration and a new local output path");

const readSql = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trimEnd();
const capture = readSql(captureFile);
const expectedCapture = "d1a83a48600f70be35db0eb91fdced4643c7a250b420d0e495dc18026ae63970";
assert.equal(createHash("sha256").update(capture + "\n").digest("hex"), expectedCapture,
  "The source migration differs from the reviewed PR #43 migration");
const sections = [capture,
  readSql(new URL("./catalogue-outbox-retention.sql", import.meta.url)),
  readSql(new URL("./catalogue-sitemap-only.sql", import.meta.url))].map(sql => {
  assert.equal(sql.match(/^BEGIN;$/gm)?.length, 1, "Expected exactly one outer transaction");
  assert.match(sql, /\nCOMMIT;$/);
  return sql.replace(/^BEGIN;\n/m, "").replace(/\nCOMMIT;$/, "");
});

// Prepare bytes only. The caller still checks readiness and migration history
// before executing the reviewed package in the approved source window.
writeFileSync(output, "BEGIN;\n" + sections.join("\n\n") + "\nCOMMIT;\n", { flag: "wx" });
