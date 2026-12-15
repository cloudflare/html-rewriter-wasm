use super::handlers::{
    DocumentContentHandlers, ElementContentHandlers, HandlerJsErrorWrap, IntoNativeHandlers,
};
use super::*;
use js_sys::{Function as JsFunction, Promise as JsPromise, Uint8Array};
use lol_html::errors::RewritingError;
use lol_html::{
    DocumentContentHandlers as NativeDocumentContentHandlers,
    ElementContentHandlers as NativeElementContentHandlers, HtmlRewriter as NativeHTMLRewriter,
    OutputSink, Selector, Settings,
};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    // The promises that output sinks returned last, by the Asyncify stack of
    // their rewriter. See `take_output_sink_promise`.
    static OUTPUT_SINK_PROMISES: RefCell<HashMap<usize, JsPromise>> = RefCell::new(HashMap::new());
}

/// Takes the promise that the output sink of a rewriter returned from its last
/// call, if it returned one and nobody has taken it yet.
///
/// An output sink can't hold up the rewriter: `lol-html` calls it from places
/// where the rewriter can't be suspended. It returns a promise to ask for a
/// pause instead, and content that arrives from a stream waits for that promise
/// before it reads on, so that the stream is read only as fast as the output is
/// consumed.
pub(crate) fn take_output_sink_promise(stack_ptr: *mut u8) -> Option<JsPromise> {
    OUTPUT_SINK_PROMISES.with(|promises| promises.borrow_mut().remove(&(stack_ptr as usize)))
}

struct JsOutputSink {
    func: JsFunction,
    stack_ptr: *mut u8,
}

impl JsOutputSink {
    fn new(func: &JsFunction, stack_ptr: *mut u8) -> Self {
        JsOutputSink {
            func: func.clone(),
            stack_ptr,
        }
    }
}

impl OutputSink for JsOutputSink {
    #[inline]
    fn handle_chunk(&mut self, chunk: &[u8]) {
        let this = JsValue::NULL;
        let chunk = Uint8Array::from(chunk);

        // NOTE: the error is handled in the JS wrapper.
        let result = self.func.call1(&this, &chunk).unwrap();
        if let Ok(promise) = result.dyn_into::<JsPromise>() {
            OUTPUT_SINK_PROMISES.with(|promises| {
                promises
                    .borrow_mut()
                    .insert(self.stack_ptr as usize, promise)
            });
        }
    }
}

impl Drop for JsOutputSink {
    fn drop(&mut self) {
        take_output_sink_promise(self.stack_ptr);
    }
}

//noinspection RsTypeCheck
fn rewriting_error_to_js(err: RewritingError) -> JsValue {
    match err {
        RewritingError::ContentHandlerError(err) => err.downcast::<HandlerJsErrorWrap>().unwrap().0,
        _ => JsValue::from(err.to_string()),
    }
}

// Size of the buffer that Asyncify saves the WebAssembly call stack and locals
// into when a rewriter is suspended. Keep in sync with `src/asyncify.js`.
const ASYNCIFY_STACK_SIZE: usize = 1024;
// Size of the stack that a rewriter's Rust code runs on. See `src/asyncify.js`
// for why each rewriter has its own. Keep in sync with `src/asyncify.js`.
const SHADOW_STACK_SIZE: usize = 64 * 1024;

#[wasm_bindgen]
#[derive(Default)]
pub struct HTMLRewriter {
    selectors: Vec<Selector>,
    element_content_handlers: Vec<NativeElementContentHandlers<'static>>,
    document_content_handlers: Vec<NativeDocumentContentHandlers<'static>>,
    output_sink: Option<JsOutputSink>,
    inner: Option<NativeHTMLRewriter<'static, JsOutputSink>>,
    inner_constructed: bool,
    asyncify_stack: Vec<u8>,
    enable_esi_tags: bool,
}

#[wasm_bindgen]
extern "C" {
    pub type HTMLRewriterOptions;

    #[wasm_bindgen(structural, method, getter, js_name = enableEsiTags)]
    pub fn enable_esi_tags(this: &HTMLRewriterOptions) -> Option<bool>;
}

#[wasm_bindgen]
impl HTMLRewriter {
    #[wasm_bindgen(constructor)]
    pub fn new(output_sink: &JsFunction, options: Option<HTMLRewriterOptions>) -> Self {
        // The buffer stays where it is when the rewriter is moved
        let mut asyncify_stack = vec![0; ASYNCIFY_STACK_SIZE + SHADOW_STACK_SIZE];
        HTMLRewriter {
            output_sink: Some(JsOutputSink::new(output_sink, asyncify_stack.as_mut_ptr())),
            asyncify_stack,
            enable_esi_tags: options.and_then(|o| o.enable_esi_tags()).unwrap_or(false),
            ..Self::default()
        }
    }

    fn assert_not_fully_constructed(&self) -> JsResult<()> {
        if self.inner_constructed {
            Err("Handlers can't be added after write.".into())
        } else {
            Ok(())
        }
    }

    fn inner_mut(&mut self) -> JsResult<&mut NativeHTMLRewriter<'static, JsOutputSink>> {
        Ok(match self.inner {
            Some(ref mut inner) => inner,
            None => {
                let output_sink = self.output_sink.take().unwrap();

                let mut settings = Settings::new().with_enable_esi_tags(self.enable_esi_tags);
                for (selector, handlers) in self
                    .selectors
                    .drain(..)
                    .zip(self.element_content_handlers.drain(..))
                {
                    settings =
                        settings.append_element_content_handler((Cow::Owned(selector), handlers));
                }
                for handlers in self.document_content_handlers.drain(..) {
                    settings = settings.append_document_content_handler(handlers);
                }

                let rewriter = NativeHTMLRewriter::new(settings, output_sink);

                self.inner = Some(rewriter);
                self.inner_constructed = true;

                self.inner.as_mut().unwrap()
            }
        })
    }

    pub fn on(&mut self, selector: &str, handlers: ElementContentHandlers) -> JsResult<()> {
        self.assert_not_fully_constructed()?;

        let selector = selector.parse::<Selector>().into_js_result()?;

        self.selectors.push(selector);
        let stack_ptr = self.asyncify_stack_ptr();
        self.element_content_handlers
            .push(handlers.into_native(stack_ptr));

        Ok(())
    }

    #[wasm_bindgen(js_name=onDocument)]
    pub fn on_document(&mut self, handlers: DocumentContentHandlers) -> JsResult<()> {
        self.assert_not_fully_constructed()?;
        let stack_ptr = self.asyncify_stack_ptr();
        self.document_content_handlers
            .push(handlers.into_native(stack_ptr));

        Ok(())
    }

    pub fn write(&mut self, chunk: &[u8]) -> JsResult<()> {
        self.inner_mut()?
            .write(chunk)
            .map_err(rewriting_error_to_js)
    }

    pub fn end(&mut self) -> JsResult<()> {
        self.inner_mut()?;
        // Rewriter must be constructed by self.inner_mut()
        self.inner
            .take()
            .unwrap()
            .end()
            .map_err(rewriting_error_to_js)
    }

    #[wasm_bindgen(getter=asyncifyStackPtr)]
    pub fn asyncify_stack_ptr(&mut self) -> *mut u8 {
        self.asyncify_stack.as_mut_ptr()
    }
}
