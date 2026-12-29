import { createHash } from 'node:crypto';
import { withdrawalDigests } from '../src/lib/catalogue-identity.mjs';

// Never embed the private path inventory in the repository or client bundle.
// Apply to the isolated release archive only. Order precedes Next routing.
export function withdrawalRoutes(paths) {
  if (!Array.isArray(paths) || paths.length !== 13 ||
      !paths.every(path => typeof path === 'string' && /^\/(game|developers)\/[a-z0-9_-]{1,150}$/.test(path)) ||
      paths.map(path => createHash('sha256').update(path).digest('hex')).sort().join(',') !== withdrawalDigests)
    throw Error('Withdrawal inventory mismatch');
  return paths.map(path => ({
    src: '^' + path + '/?$',
    dest: '/withdrawn',
    methods: ['GET', 'HEAD'],
  }));
}
