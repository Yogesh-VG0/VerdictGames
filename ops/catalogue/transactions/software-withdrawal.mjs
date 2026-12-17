const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function softwareIdentity(rows) {
  const row = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (!row || Object.keys(row).sort().join() !== "appId,expectedSlug,gameId" ||
      typeof row.gameId !== "string" || !uuid.test(row.gameId) ||
      typeof row.expectedSlug !== "string" || !/^[a-z0-9-]{1,100}$/.test(row.expectedSlug) ||
      !Number.isSafeInteger(row.appId) || row.appId < 1 || row.appId > 4294967295) {
    throw new TypeError("Invalid reviewed software identity");
  }
  return row;
}

export function validSoftwareCommand(command) {
  if (command?.action !== 'withdraw-software' || Object.keys(command).sort().join() !== 'action,actorId,id,rows' ||
      typeof command.id !== 'string' || !uuid.test(command.id) ||
      typeof command.actorId !== 'string' || !uuid.test(command.actorId)) return false;
  try { softwareIdentity(command.rows); return true; } catch { return false; }
}
