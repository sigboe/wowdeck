// WoWDeck's Agent helper (GLOSSARY: Agent helper). Ships inside the engine
// as data; AgentHelper.ts writes it into the prefix's mailbox folder and
// starts it through the prefix runner, in a headless gamescope:
//
//   cscript.exe //nologo <mailbox>\agent-helper.js <mailbox>
//
// The .js ending is what selects JScript: Proton's Wine cscript takes the
// engine from the file extension and exits at once on //E:JScript (E-22 on
// kaptan).
//
// It starts Blizzard's Agent, takes the Agent's token from GET /agent (only
// a caller inside the prefix gets one; the host gets 401) and stays
// connected: the Agent quits 10 s after its last client idles (spike #366),
// so the helper calls it at least every KEEPALIVE_MS. The token stays in
// this process: every body written to the mailbox has it redacted.
//
// Windows Script Host's JScript is ES3: no JSON, no String#trim, no
// Array#indexOf. Everything Windows-only sits in wshIo(), so the engine's
// tests run AgentHelper() itself against a recorded Agent.
//
// The mailbox protocol (UTF-16LE files with a byte-order mark; the engine
// side is AgentHelper.ts). Every file is written beside its name with
// ".tmp" and moved into place, so a reader never sees half a file.
//
//   state      written by the helper: {"state":"starting"},
//              {"state":"ready","polls":<n>,"agent":"<GET /agent body>"},
//              {"state":"failed","error":"<code>"} or {"state":"stopped"}.
//   req-<n>    written by the engine, n counting up from 1: lines
//              "<command>\n<arg>\n<arg>\n<rest>". The helper takes them in
//              order and removes each.
//   res-<n>    the helper's answer to req-<n>: "<HTTP status>\n<body>", or
//              "error <code>\n<detail>".
//
// Commands: "call\n<METHOD>\n<path>\n<body>" makes one Agent call with the
// token (a 401 fetches a new token once and repeats the call); "stop" ends
// the Agent and the helper. Later Install WoW steps are Agent calls, so they
// need no new command; a new kind of request adds one to `commands`.

var KEEPALIVE_MS = 1000;
var ANSWER_MS = 90000;
var GONE_AFTER = 5;
var AGENT_ROOT = "C:\\ProgramData\\Battle.net\\Agent";

function AgentHelper(io, mailbox) {
  var phase = "begin", token = "", port = 0, polls = 0, lastCall = 0, startedAt = 0, failures = 0, agent = null;

  function trim(text) {
    return String(text).replace(/^\s+|\s+$/g, "");
  }
  function redact(text) {
    return String(text).replace(/("authorization"\s*:\s*")[^"]*/g, "$1<redacted>");
  }
  function quote(text) {
    return '"' + String(text).replace(/[\\"\u0000-\u001f]/g, function (c) {
      if (c == "\\" || c == '"') return "\\" + c;
      var hex = c.charCodeAt(0).toString(16);
      return "\\u" + "0000".substring(hex.length) + hex;
    }) + '"';
  }
  function file(name) {
    return mailbox + "\\" + name;
  }
  function state(json) {
    io.write(file("state"), json);
  }
  function endAgent() {
    if (agent) {
      try {
        agent.terminate();
      } catch (e) {}
      agent = null;
    }
  }
  function fail(code) {
    endAgent();
    state('{"state":"failed","error":' + quote(code) + "}");
    phase = "done";
  }

  // The newest Agent.<build>\Agent.exe: Battle.net's updates leave older ones beside it.
  function agentExe() {
    if (!io.exists(AGENT_ROOT)) return "";
    var names = io.list(AGENT_ROOT), best = -1, m, i;
    for (i = 0; i < names.length; i++) {
      m = /^Agent\.(\d+)$/.exec(names[i]);
      if (m && Number(m[1]) > best && io.exists(AGENT_ROOT + "\\" + names[i] + "\\Agent.exe")) best = Number(m[1]);
    }
    return best < 0 ? "" : AGENT_ROOT + "\\Agent." + best + "\\Agent.exe";
  }
  // The Agent's port from Agent.dat; 0 when there is none.
  function agentPort() {
    var path = AGENT_ROOT + "\\Agent.dat";
    if (!io.exists(path)) return 0;
    var text = trim(io.read(path));
    return /^\d+$/.test(text) ? Number(text) : 0;
  }

  function http(method, path, body) {
    lastCall = io.now();
    return io.http(port, method, path, body || "", token);
  }
  // GET /agent: the token, and what the state file reports.
  function authorize() {
    token = "";
    var r = http("GET", "/agent", "");
    if (r.status == 200) {
      var m = /"authorization"\s*:\s*"([^"]+)"/.exec(r.text);
      if (m) token = m[1];
    }
    return r;
  }
  function call(method, path, body) {
    var r = http(method, path, body);
    if (r.status == 401) {
      authorize();
      r = http(method, path, body);
    }
    return r;
  }

  function begin() {
    var exe = agentExe();
    if (!exe) return fail("agent_missing");
    if (!agentPort()) return fail("agent_dat_missing");
    state('{"state":"starting"}');
    agent = io.start('"' + exe + '" --internalclienttools');
    startedAt = io.now();
    phase = "connecting";
  }

  // Until the Agent answers: a refused connection means it is still starting.
  function connect() {
    port = agentPort();
    if (!port) return fail("agent_dat_missing");
    var r = null;
    try {
      r = authorize();
    } catch (e) {}
    if (r && r.status == 401) return fail("unauthorized");
    if (r && r.status == 200) {
      if (!token) return fail("agent_unexpected");
      ready(r.text);
      phase = "ready";
      return;
    }
    if (io.now() - startedAt >= ANSWER_MS) fail("agent_no_answer");
  }

  function ready(agentBody) {
    state('{"state":"ready","polls":' + polls + ',"agent":' + quote(redact(agentBody)) + "}");
  }

  var commands = {
    call: function (args) {
      var r = call(args[0], args[1], args[2]);
      return r.status + "\n" + redact(r.text);
    },
    stop: function () {
      endAgent();
      state('{"state":"stopped"}');
      phase = "done";
      return "stopped\n";
    }
  };

  // One request: "<command>\n<arg>\n<arg>\n<rest>" (the last part keeps its newlines).
  function serve(text) {
    var parts = String(text).split("\n"), name = parts[0], args = parts.slice(1, 3);
    args.push(parts.slice(3).join("\n"));
    if (!commands.hasOwnProperty(name)) return "error unknown_command\n" + name;
    try {
      return commands[name](args);
    } catch (e) {
      return "error agent_unreachable\n" + (e.message || e);
    }
  }

  function requests() {
    var names = io.list(mailbox), found = [], i, m;
    for (i = 0; i < names.length; i++) {
      m = /^req-(\d+)$/.exec(names[i]);
      if (m) found.push(Number(m[1]));
    }
    return found.sort(function (a, b) {
      return a - b;
    });
  }

  function serveRequests() {
    var ids = requests(), i, text;
    for (i = 0; i < ids.length && phase == "ready"; i++) {
      text = io.read(file("req-" + ids[i]));
      io.remove(file("req-" + ids[i]));
      io.write(file("res-" + ids[i]), serve(text));
    }
  }

  function keepAlive() {
    if (io.now() - lastCall < KEEPALIVE_MS) return;
    var r = null;
    try {
      r = call("GET", "/agent", "");
    } catch (e) {}
    if (r && r.status == 200) {
      failures = 0;
      polls++;
      ready(r.text);
    } else if (++failures >= GONE_AFTER) {
      fail("agent_gone");
    }
  }

  // One step of the loop; true once the helper is done.
  function tick() {
    if (phase == "begin") begin();
    else if (phase == "connecting") connect();
    if (phase == "ready") serveRequests();
    if (phase == "ready") keepAlive();
    return phase == "done";
  }

  return { tick: tick };
}

// Windows Script Host's objects, as AgentHelper uses them.
function wshIo() {
  var fso = new ActiveXObject("Scripting.FileSystemObject"), shell = new ActiveXObject("WScript.Shell");
  function names(collection, into) {
    for (var e = new Enumerator(collection); !e.atEnd(); e.moveNext()) into.push(e.item().Name);
    return into;
  }
  return {
    now: function () {
      return new Date().getTime();
    },
    exists: function (path) {
      return fso.FileExists(path) || fso.FolderExists(path);
    },
    list: function (path) {
      var folder = fso.GetFolder(path);
      return names(folder.Files, names(folder.SubFolders, []));
    },
    // A mailbox file is UTF-16 (-1); Agent.dat is plain ASCII (0).
    read: function (path) {
      var stream = fso.OpenTextFile(path, 1, false, /\\Agent\.dat$/i.test(path) ? 0 : -1);
      var text = stream.AtEndOfStream ? "" : stream.ReadAll();
      stream.Close();
      return text;
    },
    write: function (path, text) {
      var stream = fso.CreateTextFile(path + ".tmp", true, true);
      stream.Write(text);
      stream.Close();
      if (fso.FileExists(path)) fso.DeleteFile(path);
      fso.MoveFile(path + ".tmp", path);
    },
    remove: function (path) {
      if (fso.FileExists(path)) fso.DeleteFile(path);
    },
    http: function (port, method, path, body, token) {
      var r = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
      r.SetTimeouts(10000, 10000, 60000, 60000);
      r.Open(method, "http://127.0.0.1:" + port + path, false);
      r.SetRequestHeader("User-Agent", "phoenix-agent/1.0");
      if (token) r.SetRequestHeader("Authorization", token);
      r.Send(body);
      return { status: r.Status, text: r.ResponseText };
    },
    start: function (commandLine) {
      var exec = shell.Exec(commandLine);
      return {
        terminate: function () {
          exec.Terminate();
        }
      };
    }
  };
}

if (typeof WScript !== "undefined") {
  var helper = AgentHelper(wshIo(), WScript.Arguments(0));
  while (!helper.tick()) WScript.Sleep(250);
}
