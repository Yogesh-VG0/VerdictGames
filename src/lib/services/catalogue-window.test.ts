import { expect, it } from 'vitest';
import { discoveryWindows, sitemapWindow } from './catalogue-window';

it('rotates the sitemap after each admission with four scans a day',()=>{
  const start = Date.parse('2026-12-31T00:00:00Z');
  for (const hour of [2,8,14,20]) {
    const slot = start + (hour*60+53)*60000;
    const change = slot + 37*60000;
    expect(sitemapWindow(slot+30*60000)).toBe(sitemapWindow(slot));
    expect(sitemapWindow(change-1)).toBe(sitemapWindow(slot));
    expect(sitemapWindow(change)).toBe(sitemapWindow(slot)+1);
  }
  expect(sitemapWindow(start+86400000)-sitemapWindow(start)).toBe(4);
});

it('keeps the immediate predecessor across UTC midnight, including the new year',()=>{
  const start = Date.parse('2026-12-31T00:00:00Z');
  for (let hour=0;hour<=24;hour+=6) {
    const boundary = start+hour*3600000;
    const {current,previous}=discoveryWindows(boundary);
    expect(previous).toEqual(discoveryWindows(boundary-1).current);
    expect(current.id).toBe(previous.id+1);
    expect(current.day).toBe(hour===24?'2027-01-01':'2026-12-31');
  }
});
