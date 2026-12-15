use super::handlers::{await_promise, HandlerJsErrorWrap};
use super::html_rewriter::take_output_sink_promise;
use super::*;
use js_sys::{ArrayBuffer, Promise as JsPromise, Reflect, Uint8Array};
use lol_html::html_content::{StreamingHandler, StreamingHandlerSink};
use lol_html::HandlerResult;
use wasm_bindgen::JsCast;

#[wasm_bindgen]
extern "C" {
    type ReadableStream;

    #[wasm_bindgen(method, structural, catch, js_name = getReader)]
    fn get_reader(this: &ReadableStream) -> JsResult<Reader>;

    type Reader;

    #[wasm_bindgen(method, structural, catch)]
    fn read(this: &Reader) -> JsResult<JsPromise>;

    type ReadResult;

    #[wasm_bindgen(method, getter, structural)]
    fn done(this: &ReadResult) -> bool;

    #[wasm_bindgen(method, getter, structural)]
    fn value(this: &ReadResult) -> JsValue;
}

#[wasm_bindgen(raw_module = "./asyncify.js")]
extern "C" {
    #[wasm_bindgen(js_name = cancelReader)]
    fn cancel_reader(reader: &Reader);
}

/// Content passed to the methods of content tokens that insert content.
pub(crate) enum Content {
    String(String),
    Stream(Box<StreamedContent>),
}

impl Content {
    /// Accepts a string, a `ReadableStream` or a `Response`, like the
    /// `HTMLRewriter` of Cloudflare Workers.
    pub fn from_js(
        content: JsValue,
        content_type: NativeContentType,
        stack_ptr: *mut u8,
    ) -> JsResult<Self> {
        if let Some(string) = content.as_string() {
            return Ok(Content::String(string));
        }

        let stream = if has_method(&content, "getReader") {
            content
        } else {
            // `Response`s have their stream in `body`, which is `null` if they
            // have no content
            match get(&content, "body") {
                Some(body) if body.is_null() => return Ok(Content::String(String::new())),
                Some(body) if has_method(&body, "getReader") => body,
                _ => {
                    return Err(TypeError::new(
                        "Content must be a string, a ReadableStream or a Response.",
                    )
                    .into())
                }
            }
        };

        // Locks the stream. Throws if it's locked already.
        let reader = stream.unchecked_ref::<ReadableStream>().get_reader()?;

        Ok(Content::Stream(Box::new(StreamedContent {
            reader,
            content_type,
            stack_ptr,
            done: false,
        })))
    }
}

fn get(object: &JsValue, key: &str) -> Option<JsValue> {
    if object.is_object() {
        Reflect::get(object, &JsValue::from_str(key)).ok()
    } else {
        None
    }
}

fn has_method(object: &JsValue, name: &str) -> bool {
    get(object, name).map_or(false, |method| method.is_function())
}

/// Content that is written to the output as it arrives from a `ReadableStream`.
///
/// `lol-html` asks for the content once it gets to the place in the output
/// where the content goes. The rewriter is suspended while it waits for each
/// chunk of the stream, in the same way it is suspended in async handlers.
pub(crate) struct StreamedContent {
    reader: Reader,
    content_type: NativeContentType,
    stack_ptr: *mut u8,
    done: bool,
}

// lol-html requires streaming handlers to be `Send`, but we never leave the
// thread they were created on. See also `HandlerJsErrorWrap`.
unsafe impl Send for StreamedContent {}

impl StreamedContent {
    fn read_chunk(&self) -> JsResult<Option<Vec<u8>>> {
        // Wait until the output sink wants more, if it asked for that when it
        // got the previous chunk. Fails if that promise is rejected, for
        // example because nobody is going to consume the output.
        if let Some(promise) = take_output_sink_promise(self.stack_ptr) {
            await_promise(self.stack_ptr, &promise)?;
        }
        let result = await_promise(self.stack_ptr, &self.reader.read()?)?;
        let result = result.unchecked_ref::<ReadResult>();
        if result.done() {
            return Ok(None);
        }

        let chunk = result.value();
        // Not `instanceof Uint8Array`, to accept chunks from other realms
        if ArrayBuffer::is_view(&chunk) {
            let buffer = get(&chunk, "buffer").unwrap_or(JsValue::UNDEFINED);
            let offset = get(&chunk, "byteOffset").and_then(|offset| offset.as_f64());
            let length = get(&chunk, "byteLength").and_then(|length| length.as_f64());
            if let (Some(offset), Some(length)) = (offset, length) {
                let bytes = Uint8Array::new_with_byte_offset_and_length(
                    &buffer,
                    offset as u32,
                    length as u32,
                );
                return Ok(Some(bytes.to_vec()));
            }
        }

        Err(TypeError::new("Streamed content must consist of Uint8Array chunks.").into())
    }
}

impl StreamingHandler for StreamedContent {
    fn write_all(mut self: Box<Self>, sink: &mut StreamingHandlerSink<'_>) -> HandlerResult {
        loop {
            let chunk = match self.read_chunk() {
                Ok(Some(chunk)) => chunk,
                Ok(None) => {
                    self.done = true;
                    return Ok(());
                }
                Err(e) => return Err(HandlerJsErrorWrap(e).into()),
            };

            if sink.write_utf8_chunk(&chunk, self.content_type).is_err() {
                let e = TypeError::new("Streamed content must be valid UTF-8.");
                return Err(HandlerJsErrorWrap(e.into()).into());
            }
        }
    }
}

impl Drop for StreamedContent {
    fn drop(&mut self) {
        // Tell the source of the stream that nobody is going to read the rest
        // of it, for example because the rewriter failed, or because the
        // content was replaced or removed before it was written.
        if !self.done {
            cancel_reader(&self.reader);
        }
    }
}

/// Implements methods that insert content, which is either a string, or a
/// stream that is written to the output as it arrives.
macro_rules! impl_content_methods {
    ($Ty:ident { $($(#[$attr:meta])* $method:ident or $streaming_method:ident),+ $(,)? }) => {
        #[wasm_bindgen]
        impl $Ty {
            $(
                $(#[$attr])*
                pub fn $method(
                    &mut self,
                    content: JsValue,
                    content_type: Option<ContentTypeOptions>,
                ) -> JsResult<()> {
                    let stack_ptr = self.0.stack_ptr;
                    let content_type = content_type.into_native();
                    let token = self.0.get_mut()?;
                    match crate::content::Content::from_js(content, content_type, stack_ptr)? {
                        crate::content::Content::String(content) => {
                            token.$method(&content, content_type)
                        }
                        crate::content::Content::Stream(content) => {
                            token.$streaming_method(content)
                        }
                    }
                    Ok(())
                }
            )+
        }
    };
}
pub(crate) use impl_content_methods;
