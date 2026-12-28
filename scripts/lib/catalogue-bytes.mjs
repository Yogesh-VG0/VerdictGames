export async function boundedBytes(body, length) {
  let buf;
  // Workerd returns a short view only at EOF. One sentinel byte
  // detects oversized packs without buffering untrusted excess.
  if (typeof globalThis.ReadableStreamBYOBReader?.prototype?.readAtLeast === 'function') {
    const reader = body.getReader({ mode: 'byob' });
    const capacity = length + 1;
    const { value } = await reader.readAtLeast(capacity, new Uint8Array(capacity));
    if (value?.byteLength !== length) {
      await reader.cancel();
      throw Error('Invalid pack length');
    }
    buf = value;
  } else {
    buf = new Uint8Array(length);
    const reader = body.getReader();
    let used = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.length > length) {
        await reader.cancel();
        throw Error('Invalid pack length');
      }
      buf.set(value, used);
      used += value.length;
    }
    if (used !== length) throw Error('Invalid pack length');
  }
  return buf;
}
