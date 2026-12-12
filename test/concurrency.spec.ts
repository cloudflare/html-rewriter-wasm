import test from "ava";
import { HTMLRewriter, wait } from ".";

// Each of these tests has several rewriters suspended in async handlers at the
// same time. Asyncify saves and restores the WebAssembly call stack of a
// suspended rewriter, but not the data its Rust code keeps on the stack in
// linear memory. These tests fail with corrupted output, `unreachable` or
// out-of-bounds memory errors if rewriters share that stack.

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function page(id: string, items: number): string {
  let body = "";
  for (let i = 0; i < items; i++) {
    body += `<div class="item" data-index="${i}"><span>${id} ${i}</span></div>`;
  }
  return `<html><head><title>${id}</title></head><body><main id="${id}">${body}</main></body></html>`;
}

function expected(id: string, items: number): string {
  return page(id, items)
    .replace(/<span>/g, `<span data-seen="${id}">`)
    .replace(`<main id="${id}">`, `<main id="${id}" data-id="${id}">`);
}

// Marks every <span> synchronously, and suspends at <main> until `gate` opens
function gatedRewriter(
  id: string,
  gate: Promise<void>,
  onSuspend?: () => void
) {
  return new HTMLRewriter()
    .on("main", {
      async element(element) {
        onSuspend?.();
        await gate;
        element.setAttribute("data-id", id);
      },
    })
    .on("span", {
      element(element) {
        element.setAttribute("data-seen", id);
      },
    });
}

test("resumes rewriters in the order they were suspended", async (t) => {
  // 1 and 2 are suspended, in that order, then 1 resumes and completes while 2
  // is still suspended. If rewriters shared a stack, 2's frames would now sit
  // below the top of it, and the rewriters that run next would overwrite them.
  const gate1 = deferred();
  const gate2 = deferred();
  const gate3 = deferred();
  const gate4 = deferred();
  const suspended1 = deferred();
  const suspended2 = deferred();
  const suspended3 = deferred();
  const suspended4 = deferred();

  const res1 = gatedRewriter(
    "one",
    gate1.promise,
    suspended1.resolve
  ).transform(page("one", 50));
  await suspended1.promise;
  const res2 = gatedRewriter(
    "two",
    gate2.promise,
    suspended2.resolve
  ).transform(page("two", 50));
  await suspended2.promise;

  gate1.resolve();
  t.is(await res1, expected("one", 50));

  // 3 takes the place of 1 on the stack, and 4 the place of 2
  const res3 = gatedRewriter(
    "three",
    gate3.promise,
    suspended3.resolve
  ).transform(page("three", 50));
  await suspended3.promise;
  const res4 = gatedRewriter(
    "four",
    gate4.promise,
    suspended4.resolve
  ).transform(page("four", 200));
  await suspended4.promise;

  gate2.resolve();
  t.is(await res2, expected("two", 50));
  gate4.resolve();
  t.is(await res4, expected("four", 200));
  gate3.resolve();
  t.is(await res3, expected("three", 50));
});

test("resumes rewriters in the reverse order they were suspended", async (t) => {
  const gate1 = deferred();
  const gate2 = deferred();
  const suspended1 = deferred();
  const suspended2 = deferred();

  const res1 = gatedRewriter(
    "one",
    gate1.promise,
    suspended1.resolve
  ).transform(page("one", 50));
  await suspended1.promise;
  const res2 = gatedRewriter(
    "two",
    gate2.promise,
    suspended2.resolve
  ).transform(page("two", 50));
  await suspended2.promise;

  gate2.resolve();
  t.is(await res2, expected("two", 50));
  gate1.resolve();
  t.is(await res1, expected("one", 50));
});

test("handles many concurrent rewriters suspended at different times", async (t) => {
  // Deterministic pseudo-random numbers, so that a failure can be reproduced
  let seed = 42;
  const random = (max: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % max;
  };

  const rewriters = 100;
  const results = await Promise.all(
    Array.from({ length: rewriters }, async (_, i) => {
      const id = `r${i}`;
      const items = 20 + random(200);
      const delays = Array.from({ length: items }, () =>
        random(8) === 0 ? random(10) : -1
      );
      const mainDelay = random(20);
      const res = await new HTMLRewriter()
        .on("main", {
          async element(element) {
            await wait(mainDelay);
            element.setAttribute("data-id", id);
          },
        })
        .on("div.item", {
          async element(element) {
            const delay = delays[parseInt(element.getAttribute("data-index")!)];
            if (delay >= 0) await wait(delay);
          },
        })
        .on("span", {
          element(element) {
            element.setAttribute("data-seen", id);
          },
        })
        .transform(page(id, items));
      return res === expected(id, items);
    })
  );
  t.is(results.filter(Boolean).length, rewriters);
});

test("handles rewriter started from handler of suspended rewriter", async (t) => {
  const inner = () =>
    gatedRewriter("inner", wait(5)).transform(page("inner", 30));
  const res = await new HTMLRewriter()
    .on("main", {
      async element(element) {
        const [a, b] = await Promise.all([inner(), inner()]);
        t.is(a, expected("inner", 30));
        t.is(b, expected("inner", 30));
        element.setAttribute("data-id", "outer");
      },
    })
    .on("span", {
      element(element) {
        element.setAttribute("data-seen", "outer");
      },
    })
    .transform(page("outer", 30));
  t.is(res, expected("outer", 30));
});

test("keeps suspended rewriters intact when another one fails", async (t) => {
  const gate = deferred();
  const suspended = deferred();
  const res = gatedRewriter("one", gate.promise, suspended.resolve).transform(
    page("one", 50)
  );
  await suspended.promise;

  // Fails in an async handler, while suspended
  const failAsync = new HTMLRewriter()
    .on("main", {
      async element() {
        await wait(1);
        throw new Error("Whoops!");
      },
    })
    .transform(page("two", 50));
  await t.throwsAsync(failAsync, { message: "Whoops!" });

  // Fails in a sync handler
  const failSync = new HTMLRewriter()
    .on("span", {
      element() {
        throw new Error("Whoops!");
      },
    })
    .transform(page("three", 50));
  await t.throwsAsync(failSync, { message: "Whoops!" });

  gate.resolve();
  t.is(await res, expected("one", 50));
});
