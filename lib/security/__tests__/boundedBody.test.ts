import { readBoundedJson, readBoundedText } from '../publicAcquisition';

function streamedRequest(chunks: string[], headers: Record<string, string> = {}) {
  let emitted = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (emitted >= chunks.length) { controller.close(); return; }
      controller.enqueue(new TextEncoder().encode(chunks[emitted++]) as Uint8Array<ArrayBuffer>);
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return { request: { headers: new Headers(headers), body }, emitted: () => emitted, cancelled: () => cancelled };
}

describe('bounded request body readers', () => {
  it('stops and cancels a chunked body as soon as it exceeds the limit', async () => {
    const stream = streamedRequest(['12345', '67890', 'never-read']);
    expect(await readBoundedText(stream.request, 8)).toEqual({ ok: false, reason: 'too_large' });
    expect(stream.emitted()).toBe(2);
    expect(stream.cancelled()).toBe(true);
  });

  it('rejects declared oversized bodies without consuming their stream', async () => {
    const stream = streamedRequest(['{}'], { 'content-length': '100' });
    expect(await readBoundedJson(stream.request, 8)).toEqual({ ok: false, reason: 'too_large' });
    expect(stream.emitted()).toBe(0);
  });

  it('accepts bounded valid JSON and rejects malformed UTF-8', async () => {
    expect(await readBoundedJson(streamedRequest(['{"ok":', 'true}']).request, 16))
      .toEqual({ ok: true, value: { ok: true } });
    const invalid = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(controller) { controller.enqueue(new Uint8Array([0xff]) as Uint8Array<ArrayBuffer>); controller.close(); } });
    expect(await readBoundedText({ headers: new Headers(), body: invalid }, 8))
      .toEqual({ ok: false, reason: 'invalid_json' });
  });
});
