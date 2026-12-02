// E-22 probe 2: why WinHttpRequest to 127.0.0.1 failed where localhost answered.
// Step-by-step, one member per try/catch.   cscript //nologo probe.js <mailbox> <port>
var fso = new ActiveXObject("Scripting.FileSystemObject");
var a = WScript.Arguments, mailbox = a(0), port = a(1);
var logf = mailbox + "\\probe.log";
try { if (fso.FileExists(logf)) fso.DeleteFile(logf); } catch (e) {}
function log(s) { try { var f = fso.OpenTextFile(logf, 8, true, 0); f.WriteLine(s); f.Close(); } catch (e) {} }
function err(e) {
  var m = e && e.message;
  return "0x" + ((e && typeof e.number == "number") ? (e.number >>> 0).toString(16) : 0) + " message=" + (typeof m) + ":" + (m === undefined ? "" : String(m).replace(/\s+/g, " ").substring(0, 120)) + " description=" + (e && e.description ? String(e.description).substring(0, 120) : "");
}
function T(name, fn) {
  try { var r = fn(); log("ok   " + name + (r === undefined ? "" : " => " + r)); }
  catch (e) { log("FAIL " + name + " => " + err(e)); }
}
function redact(s) { return String(s).replace(/("authorization"\s*:\s*")[^"]*/g, "$1<masked>"); }
log("== WinHttp matrix  " + new Date().getTime());
T("ProxyEnable/ProxyServer registry", function () {
  var s = new ActiveXObject("WScript.Shell"), out = [];
  for (var i = 0; i < 3; i++) {
    var k = ["ProxyEnable", "ProxyServer", "ProxyOverride"][i];
    try { out.push(k + "=" + s.RegRead("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\\" + k)); } catch (e) { out.push(k + "=" + ((e.number >>> 0) === 0x80070002 ? "absent" : "err 0x" + (e.number >>> 0).toString(16))); }
  }
  return out.join(" ");
});
T("WinHttpRequest.Option(2) on fresh object", function () { return "Option(2)=" + new ActiveXObject("WinHttp.WinHttpRequest.5.1").Option(2); });

var hosts = ["127.0.0.1", "localhost"];
for (var h = 0; h < hosts.length; h++) for (var ua = 0; ua < 2; ua++) (function (host, ua) {
  var tag = "WinHttp " + host + (ua ? " +User-Agent" : " no custom header");
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
  T(tag + ": SetTimeouts", function () { r.SetTimeouts(10000, 10000, 60000, 60000); return "ok"; });
  T(tag + ": Open GET /agent sync", function () { r.Open("GET", "http://" + host + ":" + port + "/agent", false); return "ok"; });
  if (ua) T(tag + ": SetRequestHeader User-Agent", function () { r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); return "ok"; });
  T(tag + ": Send", function () { r.Send(""); return "ok"; });
  T(tag + ": Status", function () { return r.Status; });
  T(tag + ": StatusText", function () { return r.StatusText; });
  T(tag + ": ResponseText", function () { return redact(r.ResponseText).substring(0, 160); });
  T(tag + ": GetAllResponseHeaders", function () { return String(r.GetAllResponseHeaders).replace(/\r?\n/g, " | "); });
  T(tag + ": Option(1) URL? / Option(2)", function () { return "Option(2)=" + r.Option(2); });
})(hosts[h], ua);

T("WinHttp 127.0.0.1 SetProxy(1 direct)", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000); r.SetProxy(1);
  r.Open("GET", "http://127.0.0.1:" + port + "/agent", false); r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.Send("");
  return r.Status + " " + redact(r.ResponseText).substring(0, 80);
});
T("WinHttp 127.0.0.1 header X-Test instead of User-Agent", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000);
  r.Open("GET", "http://127.0.0.1:" + port + "/agent", false); r.SetRequestHeader("X-Test", "1"); r.Send("");
  return r.Status;
});
T("WinHttp 127.0.0.1 User-Agent set BEFORE Open", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000);
  r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.Open("GET", "http://127.0.0.1:" + port + "/agent", false); r.Send("");
  return r.Status;
});
T("WinHttp 127.0.0.1 + UA, 401 path", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000);
  r.Open("GET", "http://127.0.0.1:" + port + "/unauthorized", false); r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.Send("");
  return r.Status + " " + r.ResponseText;
});
T("WinHttp 127.0.0.1 + UA + Authorization, POST /echo", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000);
  r.Open("POST", "http://127.0.0.1:" + port + "/echo", false); r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.SetRequestHeader("Authorization", "FAKE-TOKEN-0123456789"); r.Send('{"a":1}');
  return r.Status + " " + redact(r.ResponseText).substring(0, 200);
});
T("WinHttp 127.0.0.1 + UA + Authorization, GET /echo", function () {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000);
  r.Open("GET", "http://127.0.0.1:" + port + "/echo", false); r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.SetRequestHeader("Authorization", "FAKE-TOKEN-0123456789"); r.Send("");
  return r.Status + " " + redact(r.ResponseText).substring(0, 200);
});

log("== MSXML2.ServerXMLHTTP.6.0 matrix  " + new Date().getTime());
for (var h2 = 0; h2 < hosts.length; h2++) (function (host) {
  var tag = "ServerXMLHTTP " + host;
  var x;
  T(tag + ": create + setTimeouts", function () { x = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); x.setTimeouts(10000, 10000, 60000, 60000); return "ok"; });
  T(tag + ": open + UA + Authorization + send", function () { x.open("GET", "http://" + host + ":" + port + "/agent", false); x.setRequestHeader("User-Agent", "phoenix-agent/1.0"); x.setRequestHeader("Authorization", "FAKE-TOKEN-0123456789"); x.send(""); return "ok"; });
  T(tag + ": status", function () { return x.status; });
  T(tag + ": statusText", function () { return x.statusText; });
  T(tag + ": responseText", function () { return redact(x.responseText).substring(0, 160); });
  T(tag + ": getAllResponseHeaders", function () { return String(x.getAllResponseHeaders()).replace(/\r?\n/g, " | "); });
  T(tag + ": 401 path", function () { var y = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); y.setTimeouts(10000, 10000, 60000, 60000); y.open("GET", "http://" + host + ":" + port + "/unauthorized", false); y.send(""); return y.status + " " + y.responseText; });
  T(tag + ": POST body", function () { var y = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); y.setTimeouts(10000, 10000, 60000, 60000); y.open("POST", "http://" + host + ":" + port + "/echo", false); y.setRequestHeader("Content-Type", "application/json"); y.send('{"a":1}'); return y.status + " " + redact(y.responseText).substring(0, 220); });
  T(tag + ": 10 sequential GETs", function () { var t0 = new Date().getTime(), n = 0, i, y; for (i = 0; i < 10; i++) { y = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); y.setTimeouts(10000, 10000, 60000, 60000); y.open("GET", "http://" + host + ":" + port + "/agent", false); y.send(""); if (y.status == 200) n++; } return n + "/10 in " + (new Date().getTime() - t0) + " ms"; });
  T(tag + ": reuse one object for 10 GETs", function () { var t0 = new Date().getTime(), n = 0, i, y = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); y.setTimeouts(10000, 10000, 60000, 60000); for (i = 0; i < 10; i++) { y.open("GET", "http://" + host + ":" + port + "/agent", false); y.send(""); if (y.status == 200) n++; } return n + "/10 in " + (new Date().getTime() - t0) + " ms"; });
})(hosts[h2]);
T("WinHttp 127.0.0.1 + UA: 10 sequential GETs", function () {
  var t0 = new Date().getTime(), n = 0, i, r;
  for (i = 0; i < 10; i++) { r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000); r.Open("GET", "http://127.0.0.1:" + port + "/agent", false); r.SetRequestHeader("User-Agent", "phoenix-agent/1.0"); r.Send(""); if (r.Status == 200) n++; }
  return n + "/10 in " + (new Date().getTime() - t0) + " ms";
});
log("== done  " + new Date().getTime());
