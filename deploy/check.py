"""Metadata-only test. Never submit user data or follow redirects."""
from pathlib import Path
import http.client,json,os,sys
root=Path.home()
api=(root/'.config/twinport-bun/api').read_text().strip()
mcp=Path(os.environ.get('TWINPORT_MCP_KEY_FILE') or root/'.t3/projects/gemini-mcp/.local/mcp-access-token').read_text().strip()
def get(path):
    c=http.client.HTTPConnection("127.0.0.1",14328,timeout=6)
    c.request("GET",path,headers={"Authorization":"Bearer "+api})
    r=c.getresponse()
    assert r.status==200,r.status
    return json.load(r)
def query(method,params):
    public="--public" in sys.argv
    c=http.client.HTTPSConnection((root/'.config/twinport-bun/public-host').read_text().strip(),timeout=10) if public else http.client.HTTPConnection("127.0.0.1",14328,timeout=6)
    c.request("POST","/agy" if public else "/mcp",json.dumps(dict(jsonrpc="2.0",method=method,id=1,params=params)),{"Authorization":"Bearer "+mcp,"Content-Type":"application/json","Accept":"application/json, text/event-stream"})
    r=c.getresponse()
    assert r.status==200,r.status
    return json.load(r)['result']
print("local",get("/status"))
print("models",[m["id"] for m in get("/v1/models")["data"]])
tools=[t["name"] for t in query("tools/list",{})["tools"]]
print("tools",tools)
assert all(t in tools for t in ("gemini_web_start","gemini_web_get","gemini_web_status","twinport_status","twinport_task_start"))
for name in ("gemini_web_status","twinport_status"):
    d=query("tools/call",{"name":name,"arguments":{}})["structuredContent"]
    print(name,{k:v for k,v in d.items() if isinstance(v,bool)})
