// E-22 probe: what Wine's cscript (Proton Experimental 11.0) gives a WSH/JScript
// script. Each line is one feature; FAIL lines carry the error number and message.
//   cscript //nologo probe.js <mailbox> <port>
// Writes <mailbox>\probe.log (ASCII, appended after every line). Never calls
// WScript.Echo: Wine shows it as a MessageBox when interactive.
var fso = new ActiveXObject("Scripting.FileSystemObject");
var a = WScript.Arguments, mailbox = a(0), port = a(1);
var logf = mailbox + "\\probe.log";
try { if (fso.FileExists(logf)) fso.DeleteFile(logf); } catch (e) {}
function log(s) {
  try { var f = fso.OpenTextFile(logf, 8, true, 0); f.WriteLine(s); f.Close(); } catch (e) {}
}
function err(e) {
  return "0x" + ((e && typeof e.number == "number") ? (e.number >>> 0).toString(16) : 0) + " " + (e && e.message ? e.message : String(e));
}
function T(name, fn) {
  try { var r = fn(); log("ok   " + name + (r === undefined ? "" : " => " + r)); }
  catch (e) { log("FAIL " + name + " => " + err(e)); }
}
log("== host  " + new Date().getTime());

T("WScript.Version/BuildVersion", function () { return WScript.Version + " / " + WScript.BuildVersion; });
T("WScript.Name/FullName", function () { return WScript.Name + " " + WScript.FullName; });
T("WScript.ScriptFullName/ScriptName/Path", function () { return WScript.ScriptFullName + " | " + WScript.ScriptName + " | " + WScript.Path; });
T("WScript.Interactive", function () { return WScript.Interactive; });
T("typeof WSH / WScript.Timeout", function () { return typeof WSH + " / " + typeof WScript.Timeout; });
T("WScript.Arguments(0) is mailbox", function () { return WScript.Arguments(0) === mailbox; });
T("WScript.Arguments.Item(1)", function () { return WScript.Arguments.Item(1); });
T("WScript.Arguments.Count()/length", function () { return WScript.Arguments.Count() + " / " + WScript.Arguments.length; });
T("WScript.Arguments.Unnamed.Count()", function () { return WScript.Arguments.Unnamed.Count(); });
T("WScript.CreateObject(WScript.Shell)", function () { return typeof WScript.CreateObject("WScript.Shell").Environment; });
T("Exec cmd /c echo, StdOut.ReadAll, Status", function () {
  var x = new ActiveXObject("WScript.Shell").Exec("cmd.exe /c echo hello");
  var out = x.StdOut.ReadAll();
  return "status " + x.Status + " [" + out.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "") + "]";
});
T("Exec missing exe throws", function () {
  try { new ActiveXObject("WScript.Shell").Exec("no-such-e22-probe.exe"); return "NO ERROR"; } catch (e) { return "throws " + err(e); }
});
T("Exec cmd /c exit 3: Status, ExitCode", function () {
  var x = new ActiveXObject("WScript.Shell").Exec("cmd.exe /c exit 3"), n = 0;
  while (x.Status == 0 && n++ < 100) WScript.Sleep(50);
  var code = "?";
  try { code = x.ExitCode; } catch (e) { code = "ExitCode throws " + err(e); }
  return "status " + x.Status + " after " + n * 50 + " ms, " + code;
});
T("Exec ping.exe long + Terminate", function () {
  var s = new ActiveXObject("WScript.Shell"), t0 = new Date().getTime();
  var x = s.Exec("ping.exe -n 30 127.0.0.1"), s0 = x.Status, t1 = new Date().getTime();
  x.Terminate();
  var s1 = x.Status, t2 = new Date().getTime();
  return "status at start " + s0 + " (" + (t1 - t0) + " ms), after Terminate " + s1 + " (" + (t2 - t1) + " ms)";
});
T("Exec cmd long + Terminate", function () {
  var s = new ActiveXObject("WScript.Shell"), t0 = new Date().getTime();
  var x = s.Exec('cmd.exe /c "ping -n 30 127.0.0.1"'), s0 = x.Status;
  x.Terminate();
  var s1 = x.Status, t1 = new Date().getTime();
  return "status at start " + s0 + ", after Terminate " + s1 + " (" + (t1 - t0) + " ms)";
});
T("SpecialFolders(ProgramData)", function () { return new ActiveXObject("WScript.Shell").SpecialFolders("ProgramData"); });
T("ExpandEnvironmentStrings(%ProgramData%)", function () { return new ActiveXObject("WScript.Shell").ExpandEnvironmentStrings("%ProgramData%"); });
T("Environment(PROCESS)(ProgramData)", function () { return new ActiveXObject("WScript.Shell").Environment("PROCESS")("ProgramData"); });
T("Environment(PROCESS)(DISPLAY)", function () { return new ActiveXObject("WScript.Shell").Environment("PROCESS")("DISPLAY"); });
T("CurrentDirectory", function () { return new ActiveXObject("WScript.Shell").CurrentDirectory; });

log("== language  " + new Date().getTime());
T("typeof JSON", function () { return typeof JSON; });
T("JSON.stringify/parse", function () { return typeof JSON.stringify + "/" + typeof JSON.parse; });
T("String#trim", function () { return typeof "".trim; });
T("Array#indexOf", function () { return typeof [].indexOf; });
T("Array#forEach/map/filter", function () { return typeof [].forEach + "/" + typeof [].map + "/" + typeof [].filter; });
T("Object.keys", function () { return typeof Object.keys; });
T("Date.now", function () { return typeof Date.now; });
T("Function#apply/call", function () { return typeof (function () {}).apply + "/" + typeof (function () {}).call; });
T("typeof Enumerator/ActiveXObject/VBArray/GetObject", function () { return typeof Enumerator + "/" + typeof ActiveXObject + "/" + typeof VBArray + "/" + typeof GetObject; });
T("Array#sort(cmp)", function () { return [10, 2, 1].sort(function (x, y) { return x - y; }).join(","); });
T("String#replace(fn) as helper quote()", function () {
  return '"a\\b\u0001'.replace(/[\\"\u0000-\u001f]/g, function (c) {
    if (c == "\\" || c == '"') return "\\" + c;
    var hex = c.charCodeAt(0).toString(16);
    return "\\u" + "0000".substring(hex.length) + hex;
  });
});
T("String#replace($1) as helper redact()", function () { return '{"authorization":"SECRET","x":1}'.replace(/("authorization"\s*:\s*")[^"]*/g, "$1<redacted>"); });
T("RegExp.exec group", function () { return /"authorization"\s*:\s*"([^"]+)"/.exec('{"authorization":"abc"}')[1]; });
T("RegExp /^\\d+$/ .test", function () { return /^\d+$/.test("43093"); });
T("RegExp /^Agent\\.(\\d+)$/", function () { return /^Agent\.(\d+)$/.exec("Agent.9886")[1]; });
T("RegExp /\\Agent\\.dat$/i", function () { return /\\Agent\.dat$/i.test("C:\\ProgramData\\Battle.net\\Agent\\Agent.dat"); });
T("RegExp /^req-(\\d+)$/", function () { return /^req-(\d+)$/.exec("req-12")[1]; });
T("RegExp trim /^\\s+|\\s+$/g", function () { return "[" + String(" 43093\r\n").replace(/^\s+|\s+$/g, "") + "]"; });
T("hasOwnProperty.call / obj.hasOwnProperty", function () { var o = {a: 1}; return Object.prototype.hasOwnProperty.call(o, "a") + "/" + o.hasOwnProperty("a") + "/" + o.hasOwnProperty("b"); });
T("split/slice/join as helper serve()", function () { var p = "call\nGET\n/agent\n{\"a\":1}\nmore".split("\n"), args = p.slice(1, 3); args.push(p.slice(3).join("\n")); return args.join("|"); });
T("Number/String/toString(16)/substring", function () { return Number("43093") + " " + String(5) + " " + (12).toString(16) + " " + "0000".substring(2); });
T("Date.getTime across Sleep(300)", function () { var t0 = new Date().getTime(); WScript.Sleep(300); return (new Date().getTime() - t0) + " ms"; });
T("4 x Sleep(250) timing", function () { var t0 = new Date().getTime(), i; for (i = 0; i < 4; i++) WScript.Sleep(250); return (new Date().getTime() - t0) + " ms"; });
T("try/catch e.message on null.x", function () { try { null.x; return "no throw"; } catch (e) { return err(e); } });
T("throw new Error", function () { try { throw new Error("boom"); } catch (e) { return err(e); } });
T("e.message || e", function () { try { throw "plain"; } catch (e) { return (e.message || e); } });

log("== Scripting.FileSystemObject  " + new Date().getTime());
var ROOT = "C:\\ProgramData\\Battle.net\\Agent";
T("FileExists Agent.dat", function () { return fso.FileExists(ROOT + "\\Agent.dat"); });
T("FolderExists Agent root", function () { return fso.FolderExists(ROOT); });
T("read Agent.dat (format 0) + trim + /^\\d+$/", function () { var st = fso.OpenTextFile(ROOT + "\\Agent.dat", 1, false, 0); var t = st.AtEndOfStream ? "" : st.ReadAll(); st.Close(); t = String(t).replace(/^\s+|\s+$/g, ""); return t.length + "ch " + (/^\d+$/.test(t) ? "port " + t : "not a number"); });
T("GetFolder.Files + Enumerator", function () { var f = fso.GetFolder(ROOT), names = [], e; for (e = new Enumerator(f.Files); !e.atEnd(); e.moveNext()) names.push(e.item().Name); return "Count " + f.Files.Count + ": " + names.sort().join(","); });
T("GetFolder.SubFolders + Enumerator", function () { var f = fso.GetFolder(ROOT), names = [], e; for (e = new Enumerator(f.SubFolders); !e.atEnd(); e.moveNext()) names.push(e.item().Name); return "Count " + f.SubFolders.Count + ": " + names.sort().join(","); });
T("helper agentExe()", function () {
  var names = [], f = fso.GetFolder(ROOT), e, best = -1, m, i;
  for (e = new Enumerator(f.SubFolders); !e.atEnd(); e.moveNext()) names.push(e.item().Name);
  for (i = 0; i < names.length; i++) {
    m = /^Agent\.(\d+)$/.exec(names[i]);
    if (m && Number(m[1]) > best && fso.FileExists(ROOT + "\\" + names[i] + "\\Agent.exe")) best = Number(m[1]);
  }
  return best < 0 ? "" : ROOT + "\\Agent." + best + "\\Agent.exe";
});
T("helper list(mailbox)", function () { var folder = fso.GetFolder(mailbox), into = [], e; for (e = new Enumerator(folder.Files); !e.atEnd(); e.moveNext()) into.push(e.item().Name); for (e = new Enumerator(folder.SubFolders); !e.atEnd(); e.moveNext()) into.push(e.item().Name); return into.sort().join(","); });
T("read host-written req-1 (UTF-16, format -1)", function () { var st = fso.OpenTextFile(mailbox + "\\req-1", 1, false, -1); var t = st.AtEndOfStream ? "" : st.ReadAll(); st.Close(); return t.length + "ch [" + t.replace(/\n/g, "|") + "]"; });
T("ReadLine loop on req-1", function () { var st = fso.OpenTextFile(mailbox + "\\req-1", 1, false, -1), n = 0; while (!st.AtEndOfStream) { st.ReadLine(); n++; } st.Close(); return n + " lines"; });
T("write probe-state like helper (tmp, delete, move)", function () { var path = mailbox + "\\probe-state", st = fso.CreateTextFile(path + ".tmp", true, true); st.Write('{"state":"probe"}'); st.Close(); if (fso.FileExists(path)) fso.DeleteFile(path); fso.MoveFile(path + ".tmp", path); return "written"; });
T("rewrite probe-state over existing", function () { var path = mailbox + "\\probe-state", st = fso.CreateTextFile(path + ".tmp", true, true); st.Write('{"state":"probe2"}'); st.Close(); if (fso.FileExists(path)) fso.DeleteFile(path); fso.MoveFile(path + ".tmp", path); return "rewritten"; });
T("read probe-state back (format -1)", function () { var st = fso.OpenTextFile(mailbox + "\\probe-state", 1, false, -1); var t = st.ReadAll(); st.Close(); return t; });
T("delete req-2 like helper remove()", function () { var p = mailbox + "\\req-2"; if (fso.FileExists(p)) fso.DeleteFile(p); return "gone " + !fso.FileExists(p); });
T("GetTempName/CreateFolder/DeleteFolder", function () { var n = fso.GetTempName(), p = fso.BuildPath(mailbox, n); fso.CreateFolder(p); var ok = fso.FolderExists(p); fso.DeleteFolder(p); return n + " " + ok + " " + fso.FolderExists(p); });
T("DriveExists C:", function () { return fso.DriveExists("C:"); });
T("GetSpecialFolder(2).Path", function () { return fso.GetSpecialFolder(2).Path; });
T("GetFile(req-1).Size", function () { return fso.GetFile(mailbox + "\\req-1").Size; });

log("== HTTP to host dummy 127.0.0.1:" + port + "  " + new Date().getTime());
function wh(m, p, body, token) {
  var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
  r.SetTimeouts(10000, 10000, 60000, 60000);
  r.Open(m, "http://127.0.0.1:" + port + p, false);
  r.SetRequestHeader("User-Agent", "phoenix-agent/1.0");
  if (token) r.SetRequestHeader("Authorization", token);
  r.Send(body || "");
  return {status: r.Status, text: r.ResponseText, headers: r.GetAllResponseHeaders};
}
T("WinHttp GET 200 (fake /agent)", function () { var r = wh("GET", "/agent", ""); return r.status + " " + r.text.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, ""); });
T("WinHttp GET 401", function () { return wh("GET", "/unauthorized", "").status; });
T("WinHttp GET 404 + StatusText", function () { var r = wh("GET", "/notfound", ""); return r.status + " " + r.StatusText; });
T("WinHttp POST body + Authorization echoed", function () { var r = wh("POST", "/echo", '{"a":1}', "FAKE-TOKEN-0123456789"); return r.status + " " + r.text.replace(/\s+/g, " ").substring(0, 300); });
T("WinHttp GetAllResponseHeaders", function () { return wh("GET", "/agent", "").headers.replace(/\r?\n/g, " | "); });
T("WinHttp connection refused throws", function () { try { var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000); r.Open("GET", "http://127.0.0.1:" + (Number(port) + 1) + "/", false); r.Send(""); return "NO ERROR status " + r.Status; } catch (e) { return "throws " + err(e); } });
T("WinHttp via name localhost", function () { var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); r.SetTimeouts(10000, 10000, 60000, 60000); r.Open("GET", "http://localhost:" + port + "/agent", false); r.Send(""); return r.status; });
T("WinHttp 10 sequential GETs", function () { var t0 = new Date().getTime(), n = 0, i; for (i = 0; i < 10; i++) if (wh("GET", "/agent", "").status == 200) n++; return n + "/10 in " + (new Date().getTime() - t0) + " ms"; });
T("WinHttpRequest.Option(2) timeout readable", function () { var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1"); return r.Option(2); });
T("MSXML2.ServerXMLHTTP.6.0 GET", function () { try { var x = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); x.open("GET", "http://127.0.0.1:" + port + "/agent", false); x.setRequestHeader("User-Agent", "phoenix-agent/1.0"); x.send(""); return x.status + " " + String(x.responseText).replace(/\s+/g, " ").substring(0, 80); } catch (e) { return "throws " + err(e); } });
T("MSXML2.XMLHTTP.6.0 GET", function () { try { var x = new ActiveXObject("MSXML2.XMLHTTP.6.0"); x.open("GET", "http://127.0.0.1:" + port + "/agent", false); x.send(""); return x.status; } catch (e) { return "throws " + err(e); } });
T("MSXML2.ServerXMLHTTP refused", function () { try { var x = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0"); x.open("GET", "http://127.0.0.1:" + (Number(port) + 1) + "/", false); x.send(""); return "NO ERROR " + x.status; } catch (e) { return "throws " + err(e); } });

log("== done  " + new Date().getTime());
