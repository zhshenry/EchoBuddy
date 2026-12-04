#include "../../native/windows-tsf/observation.h"
#include "../../native/windows-tsf/selection.h"
#include <wrl/implements.h>
#include <algorithm>
#include <iostream>

using namespace Microsoft::WRL;
using Classic = RuntimeClassFlags<ClassicCom>;

// A document with private neighbours. Exercise the production bounded reader, without TSF registration or a window.
class Range final : public RuntimeClass<Classic, ITfRange> {
public:
    std::wstring document;
    size_t start{}, end{};
    unsigned reads{};
    bool failed{};
    HRESULT CompareStart(TfEditCookie, ITfRange* other, TfAnchor anchor, LONG* result) override {
        auto range = static_cast<Range*>(other);
        *result = static_cast<LONG>(start) - static_cast<LONG>(anchor == TF_ANCHOR_START ? range->start : range->end); return S_OK;
    }
    HRESULT CompareEnd(TfEditCookie, ITfRange* other, TfAnchor anchor, LONG* result) override {
        auto range = static_cast<Range*>(other);
        *result = static_cast<LONG>(end) - static_cast<LONG>(anchor == TF_ANCHOR_START ? range->start : range->end); return S_OK;
    }
    HRESULT GetText(TfEditCookie, DWORD flags, WCHAR* buffer, ULONG capacity, ULONG* count) override {
        reads++;
        if (failed || flags != 0) return E_FAIL;
        *count = static_cast<ULONG>((std::min)(end - start, static_cast<size_t>(capacity)));
        std::copy_n(document.data() + start, *count, buffer); return S_OK;
    }
    HRESULT SetText(TfEditCookie, DWORD, const WCHAR*, LONG) override { return E_NOTIMPL; }
    HRESULT GetFormattedText(TfEditCookie, IDataObject**) override { return E_NOTIMPL; }
    HRESULT GetEmbedded(TfEditCookie, REFGUID, REFIID, IUnknown**) override { return E_NOTIMPL; }
    HRESULT InsertEmbedded(TfEditCookie, DWORD, IDataObject*) override { return E_NOTIMPL; }
    HRESULT ShiftStart(TfEditCookie, LONG, LONG*, const TF_HALTCOND*) override { return E_NOTIMPL; }
    HRESULT ShiftEnd(TfEditCookie, LONG, LONG*, const TF_HALTCOND*) override { return E_NOTIMPL; }
    HRESULT ShiftStartToRange(TfEditCookie, ITfRange*, TfAnchor) override { return E_NOTIMPL; }
    HRESULT ShiftEndToRange(TfEditCookie, ITfRange*, TfAnchor) override { return E_NOTIMPL; }
    HRESULT ShiftStartRegion(TfEditCookie, TfShiftDir, BOOL*) override { return E_NOTIMPL; }
    HRESULT ShiftEndRegion(TfEditCookie, TfShiftDir, BOOL*) override { return E_NOTIMPL; }
    HRESULT IsEmpty(TfEditCookie, BOOL*) override { return E_NOTIMPL; }
    HRESULT Collapse(TfEditCookie, TfAnchor) override { return E_NOTIMPL; }
    HRESULT IsEqualStart(TfEditCookie, ITfRange*, TfAnchor, BOOL*) override { return E_NOTIMPL; }
    HRESULT IsEqualEnd(TfEditCookie, ITfRange*, TfAnchor, BOOL*) override { return E_NOTIMPL; }
    HRESULT AdjustForInsert(TfEditCookie, ULONG, BOOL*) override { return E_NOTIMPL; }
    HRESULT GetGravity(TfGravity*, TfGravity*) override { return E_NOTIMPL; }
    HRESULT SetGravity(TfEditCookie, TfGravity, TfGravity) override { return E_NOTIMPL; }
    HRESULT Clone(ITfRange**) override { return E_NOTIMPL; }
    HRESULT GetContext(ITfContext**) override { return E_NOTIMPL; }
};

int main() {
    unsigned checks{};
    auto require = [&](bool condition, const char* label) { if (!condition) { std::cerr << "FAIL " << label << '\n'; std::exit(1); } checks++; };
    auto range = Make<Range>(), caret = Make<Range>();
    range->document = L"private-before|only this dictation|private-after";
    range->start = 15; range->end = 34;
    caret->start = caret->end = range->end;
    std::wstring text;
    require(speech::readObservation(0, range.Get(), caret.Get(), text) && text == L"only this dictation", "range text excludes both private neighbours");
    caret->start = range->start - 1; caret->end = range->start;
    auto reads = range->reads;
    require(!speech::readObservation(0, range.Get(), caret.Get(), text) && range->reads == reads, "selection before insertion is rejected before reading");
    caret->start = range->start; caret->end = range->end + 1;
    require(!speech::readObservation(0, range.Get(), caret.Get(), text) && range->reads == reads, "selection beyond insertion is rejected before reading");
    caret->start = range->start + 2; caret->end = range->end - 2;
    require(speech::readObservation(0, range.Get(), caret.Get(), text), "an edit selection inside insertion remains eligible");
    range->document = std::wstring(speech::observationChars + 1, L'x');
    range->start = caret->start = caret->end = 0; range->end = range->document.size();
    require(!speech::readObservation(0, range.Get(), caret.Get(), text), "oversized observation is rejected instead of truncated");
    range->end--;
    require(speech::readObservation(0, range.Get(), caret.Get(), text) && text.size() == speech::observationChars, "exact limit is retained");
    range->failed = true;
    require(!speech::readObservation(0, range.Get(), caret.Get(), text), "provider read errors fail closed");
    require(!speech::readObservation(0, nullptr, caret.Get(), text), "missing insertion range is rejected");
    range->failed = false; range->end = 0;
    require(speech::readObservation(0, range.Get(), caret.Get(), text) && text.empty(), "deleting insertion does not read its neighbours");
    range->document = L"private-before|selected text|private-after";
    range->start = 15; range->end = 28; caret->start = 15; caret->end = 28;
    require(speech::selectionText(0, range.Get(), text) && text == L"selected text", "selected text excludes document neighbours");
    require(speech::originalSelection(0, caret.Get(), range.Get(), L"selected text"), "an unchanged source range can be replaced");
    require(!speech::originalSelection(0, caret.Get(), range.Get(), L"changed text"), "changed source text cannot be replaced");
    reads = range->reads; caret->end--;
    require(!speech::originalSelection(0, caret.Get(), range.Get(), L"selected text") && range->reads == reads, "a different selection is rejected before any read");
    range->document = std::wstring(speech::selectionChars + 1, L'x'); range->start = 0; range->end = range->document.size();
    require(!speech::selectionText(0, range.Get(), text), "oversized selected text is rejected");
    range->end--;
    require(speech::selectionText(0, range.Get(), text) && text.size() == speech::selectionChars, "exact selected-text limit is supported");
    range->end = 0;
    require(!speech::selectionText(0, range.Get(), text), "an insertion point cannot be read as a selected document");
    range->document = L"text\ufffcimage"; range->end = range->document.size();
    require(!speech::selectionText(0, range.Get(), text), "embedded objects cannot be silently converted to text");
    range->document = std::wstring(L"a\0b", 3); range->end = 3;
    require(!speech::selectionText(0, range.Get(), text), "embedded NUL is rejected");
    std::cout << "PASS " << checks << " bounded observation and selection checks (no registration or foreground window)\n";
}
