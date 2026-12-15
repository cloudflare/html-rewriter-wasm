// This file is also used as an ES module, in browsers: `build.sh` derives that
// module from it by rewriting the `module.exports` statement at its end, so it
// must not use `require` or anything specific to Node.js.

/**
 * @param {boolean} condition
 */
function assert(condition) {
  if (!condition) throw new Error("HTMLRewriter assertion failed");
}

/**
 * @typedef {object} WasmExports
 * @property {WebAssembly.Memory} memory
 * @property {WebAssembly.Global} __stack_pointer
 * @property {function} asyncify_get_state
 * @property {function} asyncify_start_unwind
 * @property {function} asyncify_stop_unwind
 * @property {function} asyncify_start_rewind
 * @property {function} asyncify_stop_rewind
 */

/**
 * @type {WasmExports}
 */
let wasm;

/**
 * @param {WasmExports} wasmExports
 */
function setWasmExports(wasmExports) {
  wasm = wasmExports;
}

/**
 * @type {Int32Array}
 */
let cachedInt32Memory = null;

/**
 * @returns {Int32Array}
 */
function getInt32Memory() {
  if (
    cachedInt32Memory === null ||
    cachedInt32Memory.buffer !== wasm.memory.buffer
  ) {
    cachedInt32Memory = new Int32Array(wasm.memory.buffer);
  }
  return cachedInt32Memory;
}

// https://github.com/WebAssembly/binaryen/blob/fb9de9d391a7272548dcc41cd8229076189d7398/src/passes/Asyncify.cpp#L99
const State = {
  NONE: 0,
  UNWINDING: 1,
  REWINDING: 2,
};

function assertNoneState() {
  assert(wasm.asyncify_get_state() === State.NONE);
}

// Each `HTMLRewriter` owns one buffer, at `asyncifyStackPtr`, with two regions.
// Keep the sizes in sync with `src/html_rewriter.rs`.
//
// 1. Asyncify stack: where Asyncify saves the WebAssembly call stack and locals
//    when the rewriter is suspended.
// 2. Shadow stack: the stack in linear memory that the rewriter's Rust code
//    keeps its stack-allocated data on.
//
// Asyncify doesn't know about the shadow stack: it neither saves its contents
// nor the stack pointer. With a single shadow stack, the frames of a suspended
// rewriter stay on it, and are overwritten as soon as the stack is no longer
// used in strict last-in, first-out order. That happens, for example, when two
// rewriters are suspended at the same time and the one that was suspended first
// resumes first: whatever runs after it starts from the top of the stack again,
// over the frames of the other one. Running each rewriter on its own shadow
// stack keeps its frames intact for as long as it is suspended.
const ASYNCIFY_STACK_SIZE = 1024;
const SHADOW_STACK_SIZE = 64 * 1024;
// Written just below the shadow stack to detect when it overflows.
const SHADOW_STACK_CANARY = 0x5ca1ab1e;

/**
 * Maps suspended `HTMLRewriter`s (their `asyncifyStackPtr`s) to the `Promise`
 * they are waiting for, their shadow stack pointer at the time, and how the
 * promise settled once it has.
 * `asyncifyStackPtr` acts as unique reference to `HTMLRewriter`.
 * Each rewriter MUST have AT MOST ONE pending promise at any time.
 * @type {Map<number, {promise: Promise, shadowStackPtr: number, settled?: {value: any} | {reason: any}}>}
 */
const suspended = new Map();

/**
 * @param {number} stackPtr
 * @param {Promise} promise
 */
function awaitPromise(stackPtr, promise) {
  if (wasm.asyncify_get_state() === State.REWINDING) {
    // We're back where the rewriter was suspended. Rewinding skips the code
    // that would move the stack pointer, so restore it here.
    wasm.__stack_pointer.value = suspended.get(stackPtr).shadowStackPtr;
    wasm.asyncify_stop_rewind();
    return;
  }

  assertNoneState();

  // https://github.com/WebAssembly/binaryen/blob/fb9de9d391a7272548dcc41cd8229076189d7398/src/passes/Asyncify.cpp#L106
  assert(stackPtr % 4 === 0);
  getInt32Memory().set(
    [stackPtr + 8, stackPtr + ASYNCIFY_STACK_SIZE],
    stackPtr / 4
  );

  wasm.asyncify_start_unwind(stackPtr);

  assert(!suspended.has(stackPtr));
  suspended.set(stackPtr, {
    promise,
    shadowStackPtr: wasm.__stack_pointer.value,
  });
}

/**
 * Called by a rewriter right after it resumes, for the outcome of the promise
 * it was waiting for. A rejected promise doesn't reject `wrap()` directly: the
 * rewriter is resumed with the reason instead, so that it returns from its
 * handlers, releases what it holds, and reports the reason as its own error.
 * @param {number} stackPtr
 * @returns {any} the value the promise was fulfilled with
 * @throws the reason the promise was rejected with
 */
function takeSettled(stackPtr) {
  const { settled } = suspended.get(stackPtr);
  suspended.delete(stackPtr);
  if ("reason" in settled) throw settled.reason;
  return settled.value;
}

/**
 * @param {HTMLRewriter} rewriter
 * @param {Function} fn
 * @param args
 */
async function wrap(rewriter, fn, ...args) {
  const stackPtr = rewriter.asyncifyStackPtr;
  assert(stackPtr % 4 === 0);
  const canaryIndex = (stackPtr + ASYNCIFY_STACK_SIZE) / 4;
  // The stack grows down, and its pointer must be 16-byte aligned
  const shadowStackEnd =
    (stackPtr + ASYNCIFY_STACK_SIZE + SHADOW_STACK_SIZE) & ~15;

  // Calls `fn` on the rewriter's own shadow stack
  const call = () => {
    const callerShadowStackPtr = wasm.__stack_pointer.value;
    getInt32Memory()[canaryIndex] = SHADOW_STACK_CANARY;
    wasm.__stack_pointer.value = shadowStackEnd;
    let result;
    try {
      result = fn(...args);
    } finally {
      wasm.__stack_pointer.value = callerShadowStackPtr;
    }
    if (getInt32Memory()[canaryIndex] !== SHADOW_STACK_CANARY) {
      throw new RangeError("HTMLRewriter stack overflow");
    }
    return result;
  };

  assertNoneState();
  let result = call();

  while (wasm.asyncify_get_state() === State.UNWINDING) {
    wasm.asyncify_stop_unwind();

    assertNoneState();
    const suspension = suspended.get(stackPtr);
    assert(suspension !== undefined);
    try {
      suspension.settled = { value: await suspension.promise };
    } catch (reason) {
      suspension.settled = { reason };
    }

    assertNoneState();
    wasm.asyncify_start_rewind(stackPtr);
    result = call();
  }

  assertNoneState();
  return result;
}

/**
 * Cancels a stream of content that wasn't read to its end. Whether that
 * succeeds is of no concern to the rewriter.
 * @param {ReadableStreamDefaultReader} reader
 */
function cancelReader(reader) {
  try {
    Promise.resolve(reader.cancel()).catch(() => {});
  } catch {}
}

module.exports = {
  awaitPromise,
  cancelReader,
  setWasmExports,
  takeSettled,
  wrap,
};
