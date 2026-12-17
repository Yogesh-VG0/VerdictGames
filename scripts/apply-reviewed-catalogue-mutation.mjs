import { validSoftwareCommand } from "../ops/catalogue/transactions/software-withdrawal.mjs";
import { openSync, readFileSync, fstatSync, closeSync } from "node:fs";

const [manifest, mode] = process.argv.slice(2);
if (!manifest || !['--apply', '--verify-withdrawal'].includes(mode) || process.argv.length !== 4) {
  throw Error("Supply the reviewed command manifest and --apply or --verify-withdrawal");
}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const file = openSync(manifest, "r");
let command;
try {
  const stat = fstatSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 65_536) throw Error("Invalid command manifest size");
  command = JSON.parse(readFileSync(file, "utf8"));
} finally { closeSync(file); }
const software = validSoftwareCommand(command);
if (!uuid.test(command?.id ?? "") || !uuid.test(command?.actorId ?? "") ||
    (!software && !["delete", "update", "patch", "withdraw-store"].includes(command?.action)) ||
    !Array.isArray(command?.rows) || !command.rows.length || command.rows.length > 100 ||
    Object.keys(command).some(key => !["id", "actorId", "action", "rows"].includes(key))) {
  throw Error("Invalid reviewed catalogue command");
}
const { CATALOGUE_SOURCE_MUTATION_GUARD: enabled, CATALOGUE_SOURCE_MUTATION_ORIGIN: endpoint,
  CATALOGUE_SOURCE_MUTATION_PROOF: proof } = process.env;
const origin = new URL(endpoint ?? "");
if (enabled !== "1" || origin.protocol !== "https:" || origin.origin !== endpoint || !/^[a-f0-9]{64}$/.test(proof ?? "")) {
  throw Error("Guarded operational mutation is unconfigured");
}
const verify = mode === '--verify-withdrawal';
if (verify && !software && (command.action !== 'update' || !command.rows.every(row => row.isAdult === true && row.slug === undefined))) {
  throw Error('Withdrawal verification requires a visibility-only manifest');
}
const response = await fetch(new URL(verify ? "/internal/source/withdrawal-readiness" : "/internal/source/game-mutation", origin), {
  method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
  headers: { Authorization: "Bearer " + proof, "Content-Type": "application/json" },
  body: JSON.stringify(verify && !software ? { actorId: command.actorId } : command),
});
if (!response.ok) {
  await response.body?.cancel();
  throw Error("Catalogue command could not be confirmed (" + response.status + "). Preserve the original manifest for recovery.");
}
const receipt = await response.json();
if (verify) {
  if ((software && receipt?.softwareCommandId !== command.id) || receipt?.success !== true || !Number.isSafeInteger(receipt.epoch) || receipt.epoch < 0 ||
      !/^[a-f0-9]{64}$/.test(receipt.generation ?? '')) throw Error('Invalid withdrawal readiness receipt');
  console.log(JSON.stringify({ withdrawalReady: true, epoch: receipt.epoch, generation: receipt.generation }));
} else {
  if (receipt?.success !== true || receipt?.commandId !== command.id || !Array.isArray(receipt.affected) ||
      receipt.affected.length !== command.rows.length || !command.rows.every(({ gameId }) =>
        receipt.affected.some(row => row.id === gameId))) {
    throw Error("Catalogue receipt does not match the reviewed command");
  }
  console.log(JSON.stringify({ commandId: receipt.commandId, processed: receipt.affected.length, publicationPending: true }));
}
