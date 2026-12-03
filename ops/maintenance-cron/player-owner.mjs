import { appendFileSync } from "node:fs";
import { closeDb, connectDb } from "../../scripts/lib/db-connect.mjs";
import { playerOwner, readPlayerWriterFence } from "../catalogue/publication/hosted-player-observations.mjs";

async function readOwner(env) {
  if (env.CATALOGUE_EDGE_PLAYER_WRITER !== "true") return "supabase";
  const sql = connectDb("player-writer-ownership");
  try {
    return playerOwner(await readPlayerWriterFence(sql));
  } finally {
    await closeDb(sql, "player-writer-ownership");
  }
}

appendFileSync(process.env.GITHUB_OUTPUT, `writer=${await readOwner(process.env)}\n`);
