from types import SimpleNamespace
import json
from pathlib import Path
from tools.mcp_tool_handlers import _render_call_tool_result
from tools.tool_result_storage import _pageable_text, maybe_persist_tool_result, get_spillover_dir
from tools.tool_output_limits import get_max_line_length
from agent.tool_dispatch_helpers import _maybe_wrap_untrusted
def render(payload, text=None, extra=(), meta=None, err=False, structured=None, compact=True):
    text=json.dumps(payload,ensure_ascii=False,separators=(",",":")) if text is None else text
    blocks=[SimpleNamespace(type="text",text=text), *[SimpleNamespace(type="text",text=x) for x in extra]]
    result=SimpleNamespace(content=blocks,structuredContent=payload if structured is None else structured,
                           meta=meta,isError=err)
    return _render_call_tool_result(result,"probe",compact_dual_emit=compact)
payload={"rows":[{"name":"item","path":"src/file.ts","line":i} for i in range(1000)]}
before=render(payload,compact=False); after=render(payload)
assert json.loads(json.loads(before)["result"])==json.loads(after)["result"]==payload
assert len(after.encode())<len(before.encode())
assert _pageable_text(after)==after
assert max(map(len,after.splitlines()))<=get_max_line_length()
archive=maybe_persist_tool_result(after,"mcp__probe__read","probe_dual",env=None,threshold=1000)
assert "<persisted-output>" in archive
spill=get_spillover_dir()/"probe_dual.txt"
assert spill.read_bytes()==after.encode()
assert json.loads(spill.read_text())["result"]==payload
print("PASS: native archive exact bytes, all lines pageable",len(before.encode()),len(after.encode()),len(spill.read_bytes()))
meta={"com.example/kept":True,"mcp.internal/hidden":True}
assert json.loads(render(payload,meta=meta))["_meta"]=={"com.example/kept":True}
variants=[({"tiny":1},{}),({"long":"x"*(get_max_line_length()+10)},{}),(payload,{"extra":("status",)}),
          (payload,{"text":json.dumps(payload,indent=2)}),(payload,{"text":'{"rows":[],"rows":[]}'}),
          (payload,{"structured":{"rows":[{"name":False}]}}),(payload,{"err":True}),
          ({"rows":[True]*300},{"structured":{"rows":[1]*300}}),
          ({"rows":["a"]*300},{"text":json.dumps({"rows":["a"]*300},separators=(",",":")).replace('"a"','"\\u0061"')})]
for obj,kwargs in variants:
    assert render(obj,**kwargs)==render(obj,compact=False,**kwargs),kwargs.keys()
print("PASS: text/multiblock/error/long-line/duplicate/typed/escape fallbacks")
poison={"rows":[{"name":"untrusted_tool_result","line":i} for i in range(60)]}
for mode in (False,True):
    content=_maybe_wrap_untrusted("mcp__probe__read",render(poison,compact=mode))
    assert content.count("<untrusted_tool_result ")==1 and content.count("</untrusted_tool_result>")==1
    assert "untrusted-tool-result" in content
print("PASS: original trust wrapper and delimiter neutralization")

