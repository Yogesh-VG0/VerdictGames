import { it, vi, expect } from 'vitest';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseSearchPageState, SEARCH_GENRE_OPTIONS } from '@/lib/search';
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
it.skipIf(!process.env.VG_LOCAL_MATRIX)(
  'checks pairwise Browse against disposable PostgREST',
  async () => {
    const path = process.env.VERDICT_TEST_SUPABASE_WORKDIR!;
    expect(fs.readFileSync(path + '/supabase/config.toml', 'utf8')).toMatch(
      /^project_id = "vg_accept_dec13"/m,
    );
    const status = JSON.parse(
      execFileSync(
        process.platform === 'win32' ? 'supabase.exe' : 'supabase',
        ['status', '--workdir', path, '-o', 'json'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
    expect(status.API_URL).toBe('http://127.0.0.1:55321');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', status.API_URL);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', status.ANON_KEY);
    const send = globalThis.fetch;
    vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(url instanceof Request ? url.url : url).origin !== status.API_URL)
        throw Error('External request');
      return send(url, { ...init, redirect: 'error' });
    });
    try {
      const { loadSearchResults } = await import('./search');
      const dimensions = {
        platform: [
          '',
          'PC',
          'PlayStation 4',
          'PlayStation 5',
          'Xbox One',
          'Xbox Series X|S',
          'Nintendo Switch',
          'Nintendo Switch 2',
          'macOS',
          'Linux',
          'iOS',
          'Android',
        ],
        monetization: ['', 'Paid', 'Free', 'Subscription', 'Free with Ads', 'Free with IAP', 'Unknown'],
        genre: ['', ...SEARCH_GENRE_OPTIONS],
        year: ['', ...Array.from({ length: 63 }, (_, i) => String(i + 1970))],
        sort: [
          'relevance',
          'newest',
          'upcoming',
          'recently-added',
          'top-rated',
          'popular',
          'past',
          'rising',
          'established',
          'editorial',
        ],
      };
      const cases = new Set<string>();
      const dims = Object.entries(dimensions);
      for (const [i, [a, as]] of dims.entries())
        for (const [b, bs] of dims.slice(i + 1))
          for (const x of as)
            for (const y of bs) {
              const p = new URLSearchParams();
              if (x) p.set(a, x);
              if (y && y !== 'relevance') p.set(b, y);
              if (b === 'sort' && bs.indexOf(y) >= 5) {
                p.set('sort', 'trending');
                p.set('activity', y);
              }
              cases.add(p.toString());
            }
      for (const s of [
        'platform=PC&monetization=Free&genre=Action&sort=trending&activity=popular',
        'platform=PlayStation+5&genre=RPG&sort=top-rated',
        'platform=Xbox+Series+X%7CS&genre=Survival&monetization=Paid',
      ])
        cases.add(s);
      const family: Record<string, string> = {
        'Xbox Series X|S': 'Xbox One',
        'PlayStation 5': 'PlayStation 4',
        'Nintendo Switch': 'Nintendo Switch 2',
      };
      const file = 'output/acceptance/browse.jsonl';
      fs.mkdirSync('output/acceptance', { recursive: true });
      fs.writeFileSync(file, '');
      const queue = cases.values();
      let failed = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          for (const input of queue) {
            const state = parseSearchPageState(new URLSearchParams(input)).games;
            const seen = new Set<string>(),
              issues = new Set<string>();
            let pages = 0,
              total = 0,
              exact = false,
              last = '';
            try {
              do {
                const result = await loadSearchResults({ ...state, page: ++pages });
                if (pages === 1) {
                  total = result.total;
                  exact = !!result.totalIsExact;
                }
                if (result.totalIsExact && result.total !== total) issues.add('total changed');
                for (const game of result.items) {
                  if (seen.has(game.id)) issues.add('duplicate');
                  seen.add(game.id);
                  if (state.year && !game.releaseDate?.startsWith(state.year)) issues.add('year');
                  if (
                    state.platform !== 'All' &&
                    !game.platforms.some((p) => p === state.platform || p === family[state.platform])
                  )
                    issues.add('platform');
                  if (state.monetization !== 'All' && state.monetization !== game.monetization)
                    issues.add('price');
                  if (
                    state.genre &&
                    ![...game.genres, ...(game.tags ?? [])].some(
                      (g) => g.toLowerCase() === state.genre.toLowerCase(),
                    )
                  )
                    issues.add('genre');
                  const date = game.releaseDate || '';
                  if (state.sort === 'newest' && last && date > last) issues.add('date order');
                  last = date;
                }
                if (!result.hasMore) break;
                if (pages >= 400) {
                  issues.add('pagination bound');
                  break;
                }
              } while (true);
              if (exact && seen.size !== total) issues.add('total');
            } catch (e) {
              issues.add(e instanceof Error ? e.name : 'query error');
            }
            fs.appendFileSync(
              file,
              JSON.stringify({ input, pages, total, exact, count: seen.size, issues: [...issues] }) + '\n',
            );
            if (issues.size) failed++;
          }
        }),
      );
      expect(failed).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
  1200000,
);
