import { afterEach, expect, it, vi } from 'vitest';
import { readRankPair } from './public-verdict-ranks';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const ok = {error:null};
const timeout = {error:{code:'',message:'TimeoutError: request expired'}};
function setup() {
  vi.stubEnv('NEXT_PHASE','phase-production-build');
  vi.spyOn(AbortSignal,'timeout').mockReturnValueOnce(AbortSignal.abort(new DOMException('', 'TimeoutError')))
    .mockReturnValue(new AbortController().signal);
}
it('reuses the good response and reissues only the expired Home build read with a new signal',async()=>{
  setup();
  const read = vi.fn().mockResolvedValueOnce(timeout).mockResolvedValueOnce(ok);
  const other = vi.fn().mockResolvedValue(ok);
  expect(await readRankPair(true,[other,read])).toEqual([ok,ok]);
  expect(other).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][0].aborted).toBe(false);
});
it('handles a shorter public transport timeout before the shared signal expires',async()=>{
  vi.stubEnv('NEXT_PHASE','phase-production-build');
  const read = vi.fn().mockResolvedValueOnce(timeout).mockResolvedValueOnce(ok);
  expect(await readRankPair(true,[read,async()=>ok])).toEqual([ok,ok]);
  expect(read.mock.calls[0][0].aborted).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});
it('propagates the second timeout without a third attempt',async()=>{
  setup();
  const read = vi.fn().mockResolvedValue(timeout);
  expect(await readRankPair(true,[read,async()=>ok])).toEqual([timeout,ok]);
  expect(read).toHaveBeenCalledTimes(2);
});
it.each([
  [false,true,timeout,ok], [true,false,timeout,ok], [true,true,timeout,timeout],
  [true,true,{error:{code:'57014',message:'statement timeout'}},ok],
  [true,true,{error:{code:'',message:'fetch failed'}},ok],
] as const)('keeps runtime, broad failure and database boundaries %s %s %j',async(home,build,first,second)=>{
  setup();
  if (!build) vi.stubEnv('NEXT_PHASE','phase-production-server');
  const read = vi.fn().mockResolvedValue(first);
  expect(await readRankPair(home,[read,async()=>second])).toEqual([first,second]);
  expect(read).toHaveBeenCalledTimes(1);
});
