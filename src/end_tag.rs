use super::*;
use lol_html::html_content::EndTag as NativeEndTag;

#[wasm_bindgen]
pub struct EndTag(NativeRefWrap<NativeEndTag<'static>>);

impl_from_native!(NativeEndTag --> EndTag);
content::impl_content_methods!(EndTag {
    before or streaming_before,
    after or streaming_after,
});

#[wasm_bindgen]
impl EndTag {
    #[wasm_bindgen(getter=name)]
    pub fn name(&self) -> JsResult<String> {
        self.0.get().map(|e| e.name())
    }

    #[wasm_bindgen(setter=name)]
    pub fn set_name(&mut self, name: &str) -> JsResult<()> {
        self.0.get_mut().map(|e| e.set_name_str(String::from(name)))
    }

    pub fn remove(&mut self) -> JsResult<()> {
        self.0.get_mut().map(|e| e.remove())
    }
}
