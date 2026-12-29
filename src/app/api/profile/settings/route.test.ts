import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { PATCH, POST } from './route';

const mocks = vi.hoisted(() => ({
  read: vi.fn(), update: vi.fn(), upload: vi.fn(), eq: vi.fn(), result: vi.fn(),
}));
vi.mock('@/lib/supabase/auth', () => ({
  getCurrentUser: mocks.read,
  getAuthSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: await mocks.read() } }) } }),
}));
vi.mock('@/lib/supabase/server', () => ({
  getServerSupabase: () => {
    const chain = {
      select: () => chain, update: (fields: unknown) => { mocks.update(fields); return chain; },
      eq: (key: string, value: string) => { mocks.eq(key, value); return chain; },
      or: () => chain, single: mocks.result, maybeSingle: mocks.result,
    };
    return { from: () => chain, storage: { from: () => ({
      upload: mocks.upload, getPublicUrl: () => ({ data: { publicUrl: 'https://avatars.invalid/avatar.webp' } }),
    }) } };
  },
}));

const owner = { id:'auth-b', profileId:'profile-b' };
const fields = { expectedProfileId:owner.profileId, display_name:'Local B' };
const send = (body: unknown, post = false) => (post ? POST : PATCH)(
  new NextRequest('http://localhost/api/profile/settings', {
    method: post ? 'POST' : 'PATCH', body: JSON.stringify(body), headers: { 'content-type':'application/json' },
  }),
);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.read.mockResolvedValue(owner);
  mocks.result.mockResolvedValue({ data:{ id:owner.profileId }, error:null });
  mocks.upload.mockResolvedValue({ error:null });
});

it.each([false, true])('rejects an old tab before writing files or profile fields (upload %s)', async post => {
  const res = await send({ ...fields, expectedProfileId:'profile-a', avatar:'AAAA', contentType:'image/png' }, post);
  expect(res.status).toBe(409);
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('fails closed without a profile or on lookup errors', async () => {
  mocks.read.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('private diagnostic'));
  expect((await send(fields)).status).toBe(401);
  const res = await send(fields);
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain('diagnostic');
  expect(mocks.update).not.toHaveBeenCalled();
});

it.each([null, { display_name:'Missing identity' }, { ...fields, bio:[] },
  { ...fields, favorite_genres:['Action', 123] }, { ...fields, avatar_url:'https://example.invalid/tracker' },
  { ...fields, avatar:'AAAA', contentType:'image/png' }])('rejects invalid edits before saving', async input => {
  expect((await send(input)).status).toBeGreaterThanOrEqual(400);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('binds changes to the verified profile and ignores privileged fields', async () => {
  const res = await send({ ...fields, role:'admin', auth_id:'other' });
  expect(res.status).toBe(200);
  expect(mocks.read).toHaveBeenCalledWith({ strict:true });
  expect(mocks.update).toHaveBeenCalledWith({ display_name:'Local B' });
  expect(mocks.eq).toHaveBeenCalledWith('id', owner.profileId);
  expect(mocks.eq).toHaveBeenCalledWith('auth_id', owner.id);
});

it('checks the actual image type and strips metadata before uploading', async () => {
  const image = await sharp({ create:{ width:700, height:700, channels:3, background:'red' } }).withMetadata().png().toBuffer();
  const avatar = image.toString('base64');
  expect((await send({ ...fields, avatar, contentType:'image/jpeg' }, true)).status).toBe(400);
  expect(mocks.upload).not.toHaveBeenCalled();
  const res = await send({ ...fields, avatar, contentType:'image/png' });
  expect(res.status).toBe(200);
  const [path, bytes, options] = mocks.upload.mock.calls[0];
  expect(path).toBe('auth-b.webp');
  expect(options.contentType).toBe('image/webp');
  const meta = await sharp(bytes).metadata();
  expect(meta.width).toBeLessThanOrEqual(512);
  expect(meta.exif).toBeUndefined();
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ display_name:'Local B', avatar_url:expect.stringContaining('avatar.webp') }));
});

it('never reports success or returns database diagnostics for a rejected update', async () => {
  mocks.result.mockResolvedValue({ error:{ message:'private diagnostic' }, data:null });
  const res = await send(fields);
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain('diagnostic');
});
