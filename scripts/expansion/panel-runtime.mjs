import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';

const root = new URL('../../src/',import.meta.url);
const repository = new URL('../../',import.meta.url);

// Node 24 strips the existing TypeScript. Resolve only this runner's source
// graph. The web application continues using its normal Next.js resolver.
export function registerPanelSources() {
  registerHooks({
    resolve(specifier,context,nextResolve) {
      const from = context.parentURL;
      if (from?.startsWith(repository.href) && !from.includes('/node_modules/')) {
        const target = specifier.startsWith('@/') ? new URL(specifier.slice(2),root) :
          specifier.startsWith('.') ? new URL(specifier,from) : null;
        if (target?.href.startsWith(repository.href)) {
          if (specifier.startsWith('@/') && existsSync(target)) return nextResolve(target.href,context);
          if (/\.[a-z]+$/i.test(target.pathname)) return nextResolve(specifier,context);
          const typed = ['.ts','.mjs'].map(ext=>new URL(target.href+ext)).find(existsSync);
          if (typed) return nextResolve(typed.href,context);
        }
      }
      return nextResolve(specifier,context);
    },
  });
}
