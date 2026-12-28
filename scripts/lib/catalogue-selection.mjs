import { hasUnavailableStatus } from '../../src/lib/utils/release-status.ts';
import { appendCataloguePicker } from './catalogue-routes.mjs';

// The input row must come from the same verified snapshot as the game.
// A cancelled game can have a valid detail page, but the dynamic comparison
// reader intentionally rejects it. Keep the detail and omit only the picker.
export function packGameSelection({ path, row, id, entry, file, deployment, readPicker }) {
  const slug = path.match(/^\/game\/([a-z0-9-]{1,100})$/)?.[1];
  if (!slug || !id || row?.id !== id || row.slug !== slug || row.is_adult !== false ||
      !(row.release_status === null || typeof row.release_status === 'string') ||
      entry.parts.length !== 8 || entry.parts[5] !== '/game') {
    throw Error('Unverified game selection');
  }
  if (hasUnavailableStatus(row)) return { pack: file, entry };
  // Missing or incomplete output for an eligible game must stop the build.
  return appendCataloguePicker(path, entry, file, readPicker(slug), deployment);
}
