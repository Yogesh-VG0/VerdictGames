import { expect, it, vi } from 'vitest';
import { passwordAttemptGate } from './password-attempt';

it('suppresses simultaneous attempts, handles provider refusal and opens again after cooldown', async () => {
  const gate = passwordAttemptGate();
  let time = 10;
  const now = () => time;
  const request = vi.fn()
    .mockResolvedValueOnce({error:{message:'Invalid login credentials'}})
    .mockResolvedValueOnce({error:{status:429,message:'Try later'}})
    .mockResolvedValueOnce({error:null});
  const initial = gate(request, now);
  expect(await gate(request, now)).toBe('pending');
  expect(await initial).toMatchObject({message:'Invalid login credentials'});
  expect(await gate(request, now)).toBe('throttled');
  time += 59_999;
  for (let i=0;i<5;i++) expect(await gate(request, now)).toBe('throttled');
  expect(request).toHaveBeenCalledTimes(2);
  time++;
  expect(await gate(request, now)).toBeNull();
});

it('releases pending state on transport failure without retrying credentials', async () => {
  const gate = passwordAttemptGate();
  await expect(gate(async()=>{throw Error('offline')})).rejects.toThrow('offline');
  expect(await gate(async()=>({error:null}))).toBeNull();
});
