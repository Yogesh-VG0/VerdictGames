import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import EditorialBody from './EditorialBody';

const url = 'https://store.steampowered.com/app/1091500/Cyberpunk_2077/';
const body = 'Night City\n\nAI-assisted editorial assessment.';
const render = (content: string, steamAppId: number | null = 1091500) =>
  renderToStaticMarkup(createElement(EditorialBody, { content, steamAppId }));

it('preserves prose and disclosure and renders one matching citation with no opener', () => {
  const html = render(body + '\r\n' + url + '\n');
  expect(html).toContain(body);
  expect(html).toContain('href="' + url + '"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('opens in a new tab');
  expect(html.match(/<a /g)).toHaveLength(1);
});

it('keeps missing and mismatched identities and ordinary prose as escaped text', () => {
  for (const id of [null, 105600]) expect(render(body + '\n' + url, id)).not.toContain('<a ');
  for (const value of [url, body + ' ' + url, body + '\n' + url + '?t=1',
    body + '\n' + url.replace('.com/', '.com.invalid/'), body + '\n' + url + '../',
    body + '\n' + url + '\nmore', '<script>alert(1)</script>', '[source](javascript:alert(1))']) {
    expect(render(value)).not.toMatch(/<a |<script>/);
  }
});
