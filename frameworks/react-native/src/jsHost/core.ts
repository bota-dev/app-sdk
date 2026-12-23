import { Buffer } from 'buffer';
import type { JsValue, RawCoreRequest, RawCoreResponse, RawJsCoreFactory } from './contracts';
import { instantiateGeneratedCore } from './generated/core';
import type { GeneratedCoreExports } from './generated/core';

const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Actual Rust implementation compiled to JS. No WebAssembly runtime or native binding. */
export function createGeneratedJsCore(): RawJsCoreFactory & { dispose(): void } {
  const exports = instantiateGeneratedCore();
  if (exports.bota_js_abi_version() !== 1) throw new Error('Incompatible generated core ABI');
  const codecEngine = exports.bota_js_engine_new();
  if (!codecEngine) throw new Error('Cannot allocate generated core codec state');
  const engines = new Set<number>();
  let disposed = false;
  return {
    createEngine() {
      if (disposed) throw new Error('Generated core disposed');
      let handle = exports.bota_js_engine_new();
      if (!handle) throw new Error('Cannot allocate generated core workflow state');
      engines.add(handle);
      return {
        request(input: RawCoreRequest): RawCoreResponse {
          if (!handle || disposed) throw new Error('Generated core engine disposed');
          return rpc(exports, handle, input as unknown as JsValue) as unknown as RawCoreResponse;
        },
        dispose() {
          if (handle) {
            if (!disposed) exports.bota_js_engine_free(handle);
            engines.delete(handle); handle = 0;
          }
        },
      };
    },
    codec(name, input) {
      if (disposed) throw new Error('Generated core disposed');
      return unwrap(rpc(exports, codecEngine, { version: 1, action: 'codec', codec: name, input }));
    },
    validateWindow(request, effect) {
      if (disposed) throw new Error('Generated core disposed');
      // Direct typed input avoids building and serializing a generic JSON tree in Rust.
      const input = Buffer.from(JSON.stringify({ request, effect }), 'utf8');
      try { return unwrap(exchange(exports, codecEngine, input, 'validate')); }
      finally { input.fill(0); }
    },
    receiveWindow(receiverId, frame) {
      if (disposed) throw new Error('Generated core disposed');
      if (!Number.isInteger(receiverId) || receiverId <= 0 || receiverId > 0xffffffff) {
        throw new Error('Invalid V2 receiver handle');
      }
      const output: { ciphertext?: Uint8Array } = {};
      const action = unwrap(exchange(exports, codecEngine, frame, receiverId, output));
      return { action, ciphertext: output.ciphertext };
    },
    tryReceiveData(receiverId, frame) {
      if (disposed) throw new Error('Generated core disposed');
      if (!Number.isInteger(receiverId) || receiverId <= 0 || receiverId > 0xffffffff) {
        throw new Error('Invalid V2 receiver handle');
      }
      // A non-DATA result falls through to the existing control-frame decoder.
      // The caller owns the notification and clears it once all readers are done.
      if (!frame.byteLength) return null;
      return unwrap(exchange(exports, codecEngine, frame, receiverId));
    },
    dispose() {
      if (disposed) return;
      for (const handle of engines) exports.bota_js_engine_free(handle);
      engines.clear();
      exports.bota_js_engine_free(codecEngine);
      disposed = true;
    },
  };
}

function unwrap(value: JsValue): JsValue {
  const response = value as { ok: boolean; result?: JsValue; error?: { code: string; operation: string; retryable: boolean; detail?: string } };
  if (!response.ok) {
    const error = new Error(response.error?.detail ?? response.error?.code ?? 'Generated codec rejected input');
    Object.assign(error, response.error, { protocolStatus: (response.error as { protocol_status?: number } | undefined)?.protocol_status });
    throw error;
  }
  return response.result ?? null;
}

function rpc(exports: GeneratedCoreExports, engine: number, input: JsValue): JsValue {
  const encoded = Buffer.from(JSON.stringify(input), 'utf8');
  try { return exchange(exports, engine, encoded); } finally { encoded.fill(0); }
}

function exchange(exports: GeneratedCoreExports, engine: number, encoded: Uint8Array,
                  receiverId?: number | 'validate', window?: { ciphertext?: Uint8Array }): JsValue {
  if (encoded.byteLength > MAX_MESSAGE_BYTES) throw new Error('Core message exceeds bound');
  const request = exports.bota_js_buffer_alloc(encoded.byteLength);
  if (!request) throw new Error('Cannot allocate core message');
  let response = 0;
  try {
    writeBuffer(exports, request, encoded);
    response = receiverId === 'validate'
      ? exports.bota_js_validate_window(engine, request)
      : receiverId === undefined
      ? exports.bota_js_rpc(engine, request)
      : window ? exports.bota_js_receive_window(engine, receiverId, request)
        : exports.bota_js_receive_data(engine, receiverId, request);
    if (!response) throw new Error('Core message failed');
    const length = exports.bota_js_buffer_len(response) >>> 0;
    const pointer = exports.bota_js_buffer_ptr(response) >>> 0;
    const memory = exports.memory.buffer;
    if (!length || length > MAX_MESSAGE_BYTES || pointer > memory.byteLength - length) {
      throw new Error('Core returned an invalid buffer');
    }
    const bytes = new Uint8Array(memory, pointer, length);
    if (window && bytes[0] === 0) {
      if (length <= 17 || length > 17 + 65536) throw new Error('Invalid binary append length');
      // Private ABI. Preserve both u64s exactly, including offsets above Number.MAX_SAFE_INTEGER.
      const view = new DataView(memory, pointer, length);
      const decimal = (i: number) => ((BigInt(view.getUint32(i + 4, true)) << 32n)
        | BigInt(view.getUint32(i, true))).toString();
      const append = { request_id: decimal(1), offset: decimal(9) };
      window.ciphertext = bytes.slice(17); // the result buffer is released in finally
      return { ok: true, result: { AppendCiphertext: append } };
    }
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as JsValue;
  } finally {
    if (response) exports.bota_js_buffer_free(response);
    exports.bota_js_buffer_free(request);
  }
}

function writeBuffer(exports: GeneratedCoreExports, handle: number, bytes: Uint8Array): void {
  const length = exports.bota_js_buffer_len(handle) >>> 0;
  const pointer = exports.bota_js_buffer_ptr(handle) >>> 0;
  const memory = exports.memory.buffer;
  if (length !== bytes.byteLength || pointer > memory.byteLength - length) throw new Error('Invalid core allocation');
  new Uint8Array(memory, pointer, length).set(bytes);
}
