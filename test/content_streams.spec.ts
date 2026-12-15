import { TextEncoder } from "util";
import vm from "vm";
import test from "ava";
import { HTMLRewriter as RawHTMLRewriter } from "../dist/html_rewriter";
import type { Element } from "../dist/html_rewriter";
import { HTMLRewriter, wait } from ".";

// The version of @types/node we use doesn't know of these globals
const { ReadableStream, Response } = globalThis as any;

const encoder = new TextEncoder();

interface StreamState {
  pulls: number;
  cancelled: boolean;
  cancelReason?: any;
}

// Creates a stream that waits before each chunk, and records how it was used
function stream(
  chunks: (string | ArrayBufferView)[],
  options: { delay?: number; error?: Error } = {}
): any & { state: StreamState } {
  const state: StreamState = { pulls: 0, cancelled: false };
  const remaining = [...chunks];
  const readable = new ReadableStream({
    async pull(controller: any) {
      state.pulls++;
      await wait(options.delay ?? 1);
      const chunk = remaining.shift();
      if (chunk !== undefined) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk
        );
      } else if (options.error) {
        controller.error(options.error);
      } else {
        controller.close();
      }
    },
    cancel(reason: any) {
      state.cancelled = true;
      state.cancelReason = reason;
    },
  });
  readable.state = state;
  return readable;
}

const html = () => stream(["<b>stre", "am</b>", " & more"]);
const streamedHtml = "<b>stream</b> & more";
const streamedText = "&lt;b&gt;stream&lt;/b&gt; &amp; more";

// region: content methods

test("handles element content streams", async (t) => {
  const transform = (handler: (element: Element) => void) =>
    new HTMLRewriter()
      .on("p", { element: handler })
      .transform("<div><p>content</p></div>");

  let res = await transform((element) => {
    element.before(html());
    element.before(html(), { html: true });
    element.after(html(), { html: true });
    element.after(html());
  });
  t.is(
    res,
    `<div>${streamedText}${streamedHtml}<p>content</p>${streamedText}${streamedHtml}</div>`
  );

  res = await transform((element) => {
    element.prepend(html());
    element.prepend(html(), { html: true });
    element.append(html(), { html: true });
    element.append(html());
  });
  t.is(
    res,
    `<div><p>${streamedHtml}${streamedText}content${streamedHtml}${streamedText}</p></div>`
  );

  res = await transform((element) => {
    element.replace(html());
  });
  t.is(res, `<div>${streamedText}</div>`);
  res = await transform((element) => {
    element.replace(html(), { html: true });
  });
  t.is(res, `<div>${streamedHtml}</div>`);

  res = await transform((element) => {
    element.setInnerContent(html());
  });
  t.is(res, `<div><p>${streamedText}</p></div>`);
  res = await transform((element) => {
    element.setInnerContent(html(), { html: true });
  });
  t.is(res, `<div><p>${streamedHtml}</p></div>`);
});

test("handles end tag content streams", async (t) => {
  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.onEndTag((end) => {
          end.before(html(), { html: true });
          end.before(html());
          end.after(html());
          end.after(html(), { html: true });
        });
      },
    })
    .transform("<div><p>content</p></div>");
  t.is(
    res,
    `<div><p>content${streamedHtml}${streamedText}</p>${streamedHtml}${streamedText}</div>`
  );
});

test("handles comment content streams", async (t) => {
  const transform = (html: boolean) =>
    new HTMLRewriter()
      .on("p", {
        comments(comment) {
          if (comment.text === "replace") {
            comment.replace(stream(["<i>", "r", "</i>"]), { html });
          } else {
            comment.before(stream(["<i>", "b", "</i>"]), { html });
            comment.after(stream(["<i>", "a", "</i>"]), { html });
          }
        },
      })
      .transform("<p><!--around--> <!--replace--></p>");

  t.is(await transform(true), "<p><i>b</i><!--around--><i>a</i> <i>r</i></p>");
  t.is(
    await transform(false),
    "<p>&lt;i&gt;b&lt;/i&gt;<!--around-->&lt;i&gt;a&lt;/i&gt; &lt;i&gt;r&lt;/i&gt;</p>"
  );
});

test("handles text content streams", async (t) => {
  const res = await new HTMLRewriter()
    .on("p", {
      text(text) {
        if (text.text === "a") {
          text.before(stream(["<i>", "b", "</i>"]), { html: true });
          text.after(stream(["<", ">"]));
        } else if (text.text === "r") {
          text.replace(stream(["<i>", "r", "</i>"]), { html: true });
        }
      },
    })
    .transform("<p>a</p><p>r</p>");
  t.is(res, "<p><i>b</i>a&lt;&gt;</p><p><i>r</i></p>");
});

test("content stream methods allow chaining", async (t) => {
  t.plan(3);
  await new HTMLRewriter()
    .on("p", {
      element(element) {
        t.is(element.append(stream([])).prepend(stream([])), element);
        element.onEndTag((end) => {
          t.is(end.before(stream([])).after(stream([])), end);
        });
      },
      text(text) {
        if (text.text) t.is(text.before(stream([])).after(stream([])), text);
      },
    })
    .transform("<p>t</p>");
});

// endregion: content methods

// region: content

test("handles response as content", async (t) => {
  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(new Response("<b>response</b>"), { html: true });
        element.append(new Response(html()));
        element.after(new Response(null, { status: 204 }), { html: true });
      },
    })
    .transform("<p></p>");
  t.is(res, `<p><b>response</b>${streamedText}</p>`);
});

test("handles empty content stream and empty chunks", async (t) => {
  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.before(stream([]));
        element.append(stream(["", "a", new Uint8Array(0), "b", ""]));
      },
    })
    .transform("<p></p>");
  t.is(res, "<p>ab</p>");
});

test("handles characters split across chunks of content stream", async (t) => {
  const content = "é😀 <ça>";
  const bytes = encoder.encode(content);
  // One byte per chunk splits every multi-byte character
  const chunks = Array.from(bytes, (_, i) => bytes.subarray(i, i + 1));

  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(stream(chunks, { delay: 0 }), { html: true });
        element.after(stream(chunks, { delay: 0 }));
      },
    })
    .transform("<p></p>");
  t.is(res, `<p>${content}</p>é😀 &lt;ça&gt;`);
});

test("handles views on shared buffer as chunks of content stream", async (t) => {
  const buffer = encoder.encode("__<b>bold</b>__").buffer;
  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(
          stream([
            new Uint8Array(buffer, 2, 3),
            Buffer.from(buffer, 5, 4),
            new DataView(buffer, 9, 4),
          ]),
          { html: true }
        );
      },
    })
    .transform("<p></p>");
  t.is(res, "<p><b>bold</b></p>");
});

test("handles chunks of content stream from another realm", async (t) => {
  const chunk = vm.runInNewContext("new Uint8Array([60, 98, 62])");
  t.false(chunk instanceof Uint8Array);

  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(stream([chunk]), { html: true });
      },
    })
    .transform("<p></p>");
  t.is(res, "<p><b></p>");
});

test("throws on content that is neither string, stream nor response", async (t) => {
  t.plan(5);
  await new HTMLRewriter()
    .on("p", {
      element(element: any) {
        for (const content of [undefined, null, 42, {}, { body: "body" }]) {
          t.throws(() => element.append(content), {
            instanceOf: TypeError,
            message:
              "Content must be a string, a ReadableStream or a Response.",
          });
        }
      },
    })
    .transform("<p></p>");
});

test("throws on locked content stream", async (t) => {
  t.plan(1);
  await new HTMLRewriter()
    .on("p", {
      element(element) {
        const content = html();
        content.getReader();
        t.throws(() => element.append(content), { instanceOf: TypeError });
      },
    })
    .transform("<p></p>");
});

// endregion: content

// region: streaming

test("writes content stream to output as it arrives", async (t) => {
  const events: string[] = [];
  let output = "";
  const rewriter = new RawHTMLRewriter((chunk) => {
    const text = Buffer.from(chunk).toString();
    output += text;
    events.push(`output: ${text}`);
  });
  rewriter.on("p", {
    element(element) {
      const content = new ReadableStream({
        async pull(controller: any) {
          await wait(1);
          const n = events.filter((e) => e.startsWith("pull")).length + 1;
          events.push(`pull: ${n}`);
          if (n <= 3) controller.enqueue(encoder.encode(`<i>${n}</i>`));
          else controller.close();
        },
      });
      element.append(content, { html: true });
    },
  });
  try {
    await rewriter.write(encoder.encode("<p>content</p><footer>"));
    await rewriter.end();
  } finally {
    rewriter.free();
  }

  t.is(output, "<p>content<i>1</i><i>2</i><i>3</i></p><footer>");
  t.deepEqual(events, [
    "output: <p>",
    "output: content",
    "pull: 1",
    "output: <i>1</i>",
    "pull: 2",
    "output: <i>2</i>",
    "pull: 3",
    "output: <i>3</i>",
    "pull: 4",
    "output: </p>",
    "output: <footer>",
    "output: ", // lol-html signals the end of the output with an empty chunk
  ]);
});

test("reads content streams one at a time, in document order", async (t) => {
  const first = stream(["1", "2"], { delay: 5 });
  const second = stream(["3", "4"], { delay: 0 });
  const third = stream(["5", "6"], { delay: 2 });
  const res = await new HTMLRewriter()
    .on("p", {
      element(element) {
        // Registered out of order
        element.after(third);
        element.append(second);
        element.before(first);
        element.onEndTag(() => {
          t.is(first.state.pulls, 3);
          // Nothing asked for this one yet
          t.is(third.state.pulls, 1);
        });
      },
    })
    .transform("<p>-</p>");
  t.is(res, "12<p>-34</p>56");
});

test("handles content streams with async handlers", async (t) => {
  const res = await new HTMLRewriter()
    .on("p", {
      async element(element) {
        await wait(2);
        element.prepend(stream(["<b>", "1", "</b>"]), { html: true });
        element.onEndTag(async (end) => {
          await wait(2);
          end.before(stream(["<i>", "2", "</i>"]), { html: true });
        });
      },
      async text(text) {
        await wait(1);
        if (text.text) text.after(stream(["!"]));
      },
    })
    .onDocument({
      async end(end) {
        await wait(1);
        end.append("<!-- end -->", { html: true });
      },
    })
    .transform("<p>content</p>");
  t.is(res, "<p><b>1</b>content!<i>2</i></p><!-- end -->");
});

test("handles content streams in concurrent rewriters", async (t) => {
  const rewriters = 50;
  const results = await Promise.all(
    Array.from({ length: rewriters }, async (_, i) => {
      const chunks = Array.from(
        { length: 2 + (i % 7) },
        (_, j) => `<b>${i}.${j}</b>`
      );
      const res = await new HTMLRewriter()
        .on("main", {
          async element(element) {
            if (i % 3 === 0) await wait(i % 5);
            element.setAttribute("id", `${i}`);
            element.append(stream(chunks, { delay: (i * 7) % 4 }), {
              html: true,
            });
          },
        })
        .on("footer", {
          element(element) {
            element.before(stream([`<hr id="${i}">`], { delay: i % 3 }), {
              html: true,
            });
          },
        })
        .transform(`<main><p>${i}</p></main><footer>${i}</footer>`);
      return (
        res ===
        `<main id="${i}"><p>${i}</p>${chunks.join(
          ""
        )}</main><hr id="${i}"><footer>${i}</footer>`
      );
    })
  );
  t.is(results.filter(Boolean).length, rewriters);
});

// endregion: streaming

// region: errors and cancellation

test("rethrows error of content stream and can be freed", async (t) => {
  const error = new Error("Whoops!");
  let output = "";
  const rewriter = new RawHTMLRewriter((chunk) => {
    output += Buffer.from(chunk).toString();
  });
  rewriter.on("p", {
    element(element) {
      element.append(stream(["<b>1</b>"], { error }), { html: true });
    },
  });

  const promise = rewriter.write(encoder.encode("<p>content</p><footer>"));
  t.is(await t.throwsAsync(promise), error);
  // What arrived before the error was written already
  t.is(output, "<p>content<b>1</b>");
  t.notThrows(() => rewriter.free());
});

test("throws on content stream with invalid chunks and cancels it", async (t) => {
  for (const chunk of ["string", 42, null, {}, [60, 98, 62]] as any[]) {
    const content = new ReadableStream({
      pull: (controller: any) => controller.enqueue(chunk),
      cancel: () => t.pass(),
    });
    const promise = new HTMLRewriter()
      .on("p", { element: (element) => void element.append(content) })
      .transform("<p></p>");
    await t.throwsAsync(promise, {
      instanceOf: TypeError,
      message: "Streamed content must consist of Uint8Array chunks.",
    });
  }
  t.plan(5 * 2);
});

test("throws on content stream with invalid UTF-8 and cancels it", async (t) => {
  const content = stream(["valid", new Uint8Array([0xc3, 0x28]), "unread"]);
  const promise = new HTMLRewriter()
    .on("p", { element: (element) => void element.append(content) })
    .transform("<p></p>");
  await t.throwsAsync(promise, {
    instanceOf: TypeError,
    message: "Streamed content must be valid UTF-8.",
  });
  t.true(content.state.cancelled);
});

test("cancels content streams that are never written", async (t) => {
  const replaced = html();
  const removed = html();
  const afterError = html();
  const promise = new HTMLRewriter()
    .on("p", {
      element(element) {
        element.setInnerContent(replaced);
        element.setInnerContent("replacement");
      },
    })
    .on("section", {
      element(element) {
        element.replace(removed);
        element.replace("replacement");
      },
    })
    .on("footer", {
      element(element) {
        element.after(afterError);
        throw new Error("Whoops!");
      },
    })
    .transform("<p></p><section></section><footer></footer>");
  await t.throwsAsync(promise, { message: "Whoops!" });

  for (const content of [replaced, removed, afterError]) {
    t.true(content.state.cancelled);
  }
});

test("keeps other rewriters intact when a content stream fails", async (t) => {
  const slow = new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(stream(["<b>", "slow", "</b>"], { delay: 10 }), {
          html: true,
        });
      },
    })
    .transform("<p></p><footer></footer>");

  const failing = new HTMLRewriter()
    .on("p", {
      element(element) {
        element.append(stream(["a"], { error: new Error("Whoops!") }));
      },
    })
    .transform("<p></p>");
  await t.throwsAsync(failing, { message: "Whoops!" });

  t.is(await slow, "<p><b>slow</b></p><footer></footer>");
});

// endregion: errors and cancellation

// region: output sink

test("waits for a promise from the output sink before reading on", async (t) => {
  const content = stream(["a", "b", "c", "d"]);
  const output: string[] = [];
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const rewriter = new RawHTMLRewriter((chunk) => {
    output.push(Buffer.from(chunk).toString());
    // Holds up the stream once its first chunk is out
    if (output.join("").endsWith("<p>a")) return released;
  });
  rewriter.on("p", {
    element(element) {
      element.append(content, { html: true });
    },
  });
  const written = rewriter
    .write(encoder.encode("<p></p>"))
    .then(() => rewriter.end());
  await wait(50);
  t.is(output.join(""), "<p>a");
  // The chunk that was being read when the sink asked for a pause, at most
  t.true(content.state.pulls <= 3, `${content.state.pulls} pulls`);
  release();
  await written;
  rewriter.free();
  t.is(output.join(""), "<p>abcd</p>");
});

test("fails, and cancels the stream, if the promise from the output sink is rejected", async (t) => {
  const content = stream(["a", "b", "c", "d"]);
  const reason = new Error("nobody is reading");
  let output = "";
  const rewriter = new RawHTMLRewriter((chunk) => {
    output += Buffer.from(chunk).toString();
    if (output.endsWith("<p>a")) return Promise.reject(reason);
  });
  rewriter.on("p", {
    element(element) {
      element.append(content, { html: true });
    },
  });
  const error = await t.throwsAsync(
    rewriter.write(encoder.encode("<p></p>")).then(() => rewriter.end())
  );
  rewriter.free();
  t.is(error, reason);
  t.is(output, "<p>a");
  t.true(content.state.cancelled);
});

test("ignores a promise from the output sink without content streams", async (t) => {
  let output = "";
  const rewriter = new RawHTMLRewriter((chunk) => {
    output += Buffer.from(chunk).toString();
    const rejected = Promise.reject(new Error("ignored"));
    rejected.catch(() => {});
    return rejected;
  });
  rewriter.on("p", {
    element(element) {
      element.setInnerContent("new");
    },
  });
  await rewriter.write(encoder.encode("<p>old</p>"));
  await rewriter.end();
  rewriter.free();
  t.is(output, "<p>new</p>");
});
