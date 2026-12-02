#!/usr/bin/env python3
"""E-22 rerun driver (runs on kaptan as sigurdb). Not part of the engine.

  run.py probe  <probe.js>  <outdir>   # feature probe against a dummy host HTTP server
  run.py helper <helper.js> <outdir>   # the helper copy, mailbox driven like AgentHelper.ts

Launches one script in the E-17 fixture prefix through the chain the engine's
PrefixRunner builds (headless gamescope, steam-run, Steam Linux Runtime 4,
Proton Experimental `run`, Wine's cscript), watches the mailbox and every
process in the prefix, and cleans up the way AgentHelper.shutDown does:
SIGTERM, wait, SIGKILL, then the mailbox goes. Every body printed or saved
has the Agent's authorization value masked; the Agent token is never written.
"""
import glob
import http.server
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

APPID = '3988958903'
S = os.path.expanduser('~/.local/share/Steam')
ROOT = S + '/steamapps/compatdata/' + APPID
RUNTIME = S + '/steamapps/common/SteamLinuxRuntime_4'
PROTON = S + '/steamapps/common/Proton - Experimental'
MAILBOX = ROOT + '/wowdeck-agent-e22'  # not the engine's wowdeck-agent
KEPT = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL']
GAMESCOPE = '/run/current-system/sw/bin/gamescope'
STEAM_RUN = '/run/current-system/sw/bin/steam-run'

AUTH = re.compile(r'("authorization"\s*:\s*")(?!<redacted>)[^"]*')


def mask(text):
    return AUTH.sub(r'\1<masked>', text)


def clock():
    return time.strftime('%H:%M:%S') + '.%03d' % (int(time.time() * 1000) % 1000)


class Log:
    def __init__(self, outdir):
        self.path = os.path.join(outdir, 'timeline.jsonl')

    def __call__(self, event, **fields):
        line = {'clock': clock(), 't': round(time.time(), 3), 'event': event}
        line.update(fields)
        text = mask(json.dumps(line, ensure_ascii=False))
        print(text, flush=True)
        with open(self.path, 'a') as f:
            f.write(text + '\n')


def engine_env():
    for f in glob.glob('/proc/[0-9]*/comm'):
        try:
            if open(f).read().strip() != 'wowdeck-x86_64':
                continue
            raw = open(f.replace('comm', 'environ'), 'rb').read().split(b'\0')
            env = dict(x.decode().split('=', 1) for x in raw if b'=' in x)
            return {k: env[k] for k in KEPT if k in env}, int(f.split('/')[2])
        except OSError:
            pass
    raise SystemExit('engine process not found')


def prefix_processes():
    """As PrefixRunner.prefixProcesses: the exact STEAM_COMPAT_DATA_PATH entry."""
    wanted = ('STEAM_COMPAT_DATA_PATH=' + ROOT).encode()
    out = []
    for f in glob.glob('/proc/[0-9]*/environ'):
        try:
            if wanted not in open(f, 'rb').read().split(b'\0'):
                continue
            pid = int(f.split('/')[2])
            cmd = open('/proc/%d/cmdline' % pid, 'rb').read().replace(b'\0', b' ').decode(errors='replace').strip()
            out.append((pid, cmd[:170]))
        except OSError:
            pass
    return sorted(out)


def has(procs, needle):
    return any(needle in cmd.lower() for _, cmd in procs)


def engine_stop(log):
    """PrefixRunner.stop, then what is left."""
    for pid, _ in prefix_processes():
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    for _ in range(10):
        if not prefix_processes():
            return []
        time.sleep(0.5)
    left = prefix_processes()
    for pid, _ in left:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    time.sleep(1)
    return prefix_processes()


def read_text(path):
    try:
        b = open(path, 'rb').read()
    except OSError:
        return None
    if b[:2] == b'\xff\xfe':
        return b[2:].decode('utf-16le')
    return b.decode('utf8', errors='replace')


def read_state():
    text = read_text(MAILBOX + '/state')
    if text is None:
        return None, None
    try:
        return json.loads(text), text
    except ValueError:
        return None, text


def encode(text):
    return b'\xff\xfe' + text.encode('utf-16le')


def write_req(n, lines):
    path = '%s/req-%d' % (MAILBOX, n)
    with open(path + '.tmp', 'wb') as f:
        f.write(encode('\n'.join(lines)))
    os.rename(path + '.tmp', path)


def session_gamescope():
    best = None
    for f in glob.glob('/proc/[0-9]*/cmdline'):
        try:
            pid = int(f.split('/')[2])
            cmd = open(f, 'rb').read().replace(b'\0', b' ').decode(errors='replace')
        except OSError:
            continue
        if os.path.basename(cmd.split(' ')[0]) == 'gamescope' and '--backend headless' not in cmd:
            if best is None or pid < best[0]:
                best = (pid, cmd)
    return best


def shots():
    out = []
    for pattern in ('/tmp/gamescope_*.avif', '/tmp/gamescope_*.png', '/tmp/*/gamescope_*.avif', '/run/user/*/gamescope_*.avif', '/run/user/*/gamescope_*.png'):
        out += glob.glob(pattern)
    return out


def screenshot(outdir, tag):
    g = session_gamescope()
    if not g:
        return 'no session gamescope found'
    before = set(shots())
    os.kill(g[0], signal.SIGUSR2)
    deadline = time.time() + 5
    while time.time() < deadline:
        new = [p for p in shots() if p not in before]
        if new:
            time.sleep(0.7)
            src = max(new, key=os.path.getmtime)
            dst = os.path.join(outdir, 'gamescope-%s%s' % (tag, os.path.splitext(src)[1]))
            shutil.copy(src, dst)
            return '%s <- %s (USR2 to session gamescope pid %d)' % (os.path.basename(dst), src, g[0])
        time.sleep(0.2)
    return 'no new screenshot after USR2 to pid %d' % g[0]


class Dummy(http.server.BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        self.serve()

    def do_POST(self):
        self.serve()

    def send_body(self, code, body):
        data = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def serve(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(n).decode(errors='replace') if n else ''
        Dummy.seen.append({'clock': clock(), 'method': self.command, 'path': self.path,
                           'user_agent': self.headers.get('User-Agent'),
                           'authorization': self.headers.get('Authorization'), 'body': body[:200]})
        p = self.path.split('?')[0]
        if p == '/agent':
            self.send_body(200, '{"authorization":"FAKE-TOKEN-0123456789","region":"us","state":1004,'
                                '"type":"retail","version":"0.0.0-e22","user_id":"fake","user_name":"fake"}')
        elif p == '/unauthorized':
            self.send_body(401, '{"error":1}')
        elif p == '/echo':
            self.send_body(200, json.dumps({'method': self.command, 'path': self.path,
                                            'authorization': self.headers.get('Authorization'),
                                            'user_agent': self.headers.get('User-Agent'), 'body': body}))
        else:
            self.send_body(404, '{}')


def agent_summary(agent_text):
    """version/region/state/type of a GET /agent body, and whether its authorization is redacted."""
    try:
        a = json.loads(agent_text)
    except ValueError:
        return {'parse': 'failed', 'length': len(agent_text)}
    auth = a.get('authorization')
    return {k: a.get(k) for k in ('version', 'region', 'state', 'type')} | {
        'authorization': 'absent' if auth is None else ('<redacted>' if auth == '<redacted>' else 'NOT REDACTED (len %d)' % len(auth)),
        'keys': sorted(a.keys())}


def save_chain_log(raw, outdir, log):
    """Keep the chain's stderr without the per-Sleep host trace; count that trace instead."""
    sleep = 0
    kept = []
    with open(raw, 'rb') as f:
        for line in f:
            line = line.decode('utf8', errors='replace').rstrip('\n')
            if 'Host_Sleep' in line:
                sleep += 1
                continue
            kept.append(mask(line))
    with open(os.path.join(outdir, 'chain.log'), 'w') as f:
        f.write('\n'.join(kept) + '\n')
    log('chain_log', lines=len(kept), host_sleep_trace_lines=sleep)
    return kept


def main():
    mode, script, outdir = sys.argv[1:4]
    os.makedirs(outdir, exist_ok=True)
    log = Log(outdir)
    env, engine_pid = engine_env()
    log('start', mode=mode, engine_pid=engine_pid, kept_env=sorted(env), prefix_processes=prefix_processes())
    if prefix_processes():
        raise SystemExit('something already runs in the fixture prefix')

    rd = tempfile.mkdtemp(prefix='wowdeck-headless-')
    env.update(STEAM_COMPAT_DATA_PATH=ROOT, STEAM_COMPAT_CLIENT_INSTALL_PATH=S,
               STEAM_COMPAT_TOOL_PATHS=PROTON + ':' + RUNTIME, PROTON_USE_XALIA='0', XDG_RUNTIME_DIR=rd,
               WINEDEBUG='+wscript')
    shutil.rmtree(MAILBOX, ignore_errors=True)
    os.makedirs(MAILBOX)
    name = 'probe.js' if mode == 'probe' else 'agent-helper.js'
    shutil.copy(script, MAILBOX + '/' + name)

    def win(p):
        return 'Z:' + p.replace('/', '\\')

    args = [win(MAILBOX)]
    server = None
    if mode == 'probe':
        write_req(1, ['call', 'GET', '/agent', ''])
        write_req(2, ['stop'])
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Dummy)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        args.append(str(server.server_address[1]))
        log('dummy_http', port=server.server_address[1])

    # PrefixRunner.run with headless=true, verb "run", minus //E:JScript (Wine's cscript rejects it).
    cmd = [GAMESCOPE, '--backend', 'headless', '-w', '640', '-h', '480', '--',
           STEAM_RUN, RUNTIME + '/_v2-entry-point', '--verb=run', '--', PROTON + '/proton', 'run',
           'C:\\windows\\system32\\cscript.exe', '//nologo', win(MAILBOX + '/' + name)] + args
    log('command', argv=cmd)
    log('screenshot', when='before_launch', **{'file': screenshot(outdir, 'before')})
    raw_log = os.path.join(outdir, 'chain.raw.log')
    t_launch = time.time()
    with open(raw_log, 'wb') as err:
        p = subprocess.Popen(cmd, env=env, cwd=env['HOME'], stdin=subprocess.DEVNULL, stdout=err,
                             stderr=subprocess.STDOUT, start_new_session=True)
    log('launched', outer_pid=p.pid)

    proc_path = os.path.join(outdir, 'processes.jsonl')
    proc_log = open(proc_path, 'a')
    last = [None]
    seen = {}
    stop_watch = [False]

    def wine_procs(needle):
        """Every process whose command line names `needle`, with or without the prefix's env entry."""
        out = []
        for f in glob.glob('/proc/[0-9]*/cmdline'):
            try:
                pid = int(f.split('/')[2])
                cmd = open(f, 'rb').read().replace(b'\0', b' ').decode(errors='replace').strip()
            except OSError:
                continue
            if needle.lower() in cmd.lower() and not cmd.startswith(('/run/current-system/sw/bin/gamescope', 'python3', '/run/current-system/sw/bin/python3')):
                out.append([pid, cmd[:170]])
        return out

    def write_procs(tag):
        procs = prefix_processes()
        key = procs
        stamp = time.time()
        for pidc in procs:
            k = pidc[1]
            if k not in seen:
                seen[k] = [stamp, stamp]
            seen[k][1] = stamp
        if tag or key != last[0]:
            extra = {'agent_cmdline_without_env': [x for x in wine_procs('Agent.exe') if x[0] not in {q[0] for q in procs}]}
            proc_log.write(mask(json.dumps({'clock': clock(), 'tag': tag, 'processes': procs} | extra)) + '\n')
            proc_log.flush()
            last[0] = key
        return procs

    def watch():
        n = 0
        while not stop_watch[0]:
            try:
                write_procs('heartbeat' if n % 10 == 0 else None)
            except Exception as e:  # the watcher must never end the run
                log('watch_error', error=str(e))
            n += 1
            time.sleep(1)

    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()

    def wait_for(pred, timeout, what):
        """Wait for pred() to return a truthy value; None on timeout."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            v = pred()
            if v:
                return v
            if p.poll() is not None:
                return None
            time.sleep(0.25)
        return None

    def ended():
        return p.poll() is not None

    def wait_state(wanted, timeout):
        def pred():
            s, _ = read_state()
            return s if s and s.get('state') in wanted else None
        return wait_for(pred, timeout, 'state')

    ok = True
    if mode == 'probe':
        while p.poll() is None and time.time() - t_launch < 240:
            time.sleep(1)
        log('chain_exited', code=p.poll(), after_s=round(time.time() - t_launch, 1))
        text = read_text(MAILBOX + '/probe.log')
        if text is None:
            log('probe_log', present=False)
            ok = False
        else:
            with open(os.path.join(outdir, 'probe.log'), 'w') as f:
                f.write(mask(text))
            for line in text.splitlines():
                print('PROBE ' + mask(line), flush=True)
            fails = [l for l in text.splitlines() if l.startswith('FAIL')]
            oks = [l for l in text.splitlines() if l.startswith('ok')]
            log('probe_log', present=True, ok=len(oks), fail=len(fails), done='== done' in text)
            ok = not fails and '== done' in text
        with open(os.path.join(outdir, 'dummy-http.json'), 'w') as f:
            json.dump(Dummy.seen, f, indent=1)
        log('dummy_requests', count=len(Dummy.seen))
        if server:
            server.shutdown()

    else:
        # 1. The Agent starts and the helper reports ready.
        s = wait_state(('ready', 'failed', 'stopped'), 120)
        if not s:
            log('result', step='ready', ok=False, chain_exited=ended(), exit_code=p.poll(), state=read_state()[1])
            ok = False
        else:
            log('result', step='ready', ok=s['state'] == 'ready', after_s=round(time.time() - t_launch, 1),
                state=s['state'], error=s.get('error'), polls=s.get('polls'), agent=agent_summary(s.get('agent', '')))
            if s['state'] == 'ready':
                ok = ok and s['state'] == 'ready'
                # 2. 30 s idle: still alive, polls rise; a screenshot of Game Mode at half time.
                idle0 = time.time()
                polls0 = s['polls']
                samples = []
                shot_done = [False]
                host_done = [False]
                while time.time() - idle0 < 30:
                    time.sleep(1)
                    procs = write_procs('idle')
                    st, _ = read_state()
                    samples.append({'s': round(time.time() - idle0, 1), 'polls': st.get('polls') if st else None,
                                    'state': st.get('state') if st else None,
                                    'cscript': has(procs, 'cscript.exe'), 'agent': has(procs, 'agent.exe')})
                    if time.time() - idle0 >= 5 and not host_done[0]:
                        host_done[0] = True
                        # The same GET from the host: the spike saw 401 there. The body is discarded.
                        port = (read_text(ROOT + '/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.dat') or '').strip()
                        if port.isdigit():
                            r = subprocess.run(['curl', '-s', '-m', '3', '-o', '/dev/null', '-w', '%{http_code}', '-A',
                                                'phoenix-agent/1.0', 'http://127.0.0.1:%s/agent' % port], capture_output=True, text=True)
                            log('host_get_agent', from_host=True, port=port, status=r.stdout.strip(), curl_exit=r.returncode)
                    if time.time() - idle0 >= 14 and not shot_done[0]:
                        shot_done[0] = True
                        log('screenshot', when='idle', **{'file': screenshot(outdir, 'idle')})
                st, _ = read_state()
                st = st or wait_for(lambda: read_state()[0], 5, 'state') or {}
                with open(os.path.join(outdir, 'idle-samples.json'), 'w') as f:
                    json.dump(samples, f)
                alive = all(x['state'] == 'ready' and x['cscript'] and x['agent'] for x in samples)
                log('result', step='idle_30s', ok=alive and st['polls'] > polls0 and ended() is False,
                    polls_start=polls0, polls_end=st.get('polls'), samples_with_cscript=sum(x['cscript'] for x in samples),
                    samples_with_agent=sum(x['agent'] for x in samples), samples=len(samples),
                    chain_exited=ended())
                ok = ok and alive and st['polls'] > polls0
                # 3. A call through the mailbox.
                write_req(1, ['call', 'GET', '/agent', ''])
                t_call = time.time()
                answer = wait_for(lambda: read_text(MAILBOX + '/res-1'), 40, 'res-1')
                if answer is None:
                    log('result', step='call', ok=False, chain_exited=ended(), state=read_state()[1])
                    ok = False
                else:
                    os.remove(MAILBOX + '/res-1')
                    head, _, rest = answer.partition('\n')
                    log('result', step='call', ok=head.strip() == '200', after_s=round(time.time() - t_call, 2),
                        status=head.strip(), agent=agent_summary(rest), polls=read_state()[0].get('polls') if read_state()[0] else None)
                    ok = ok and head.strip() == '200'
                # 4. Stop ends the Agent and the helper.
                write_req(2, ['stop'])
                t_stop = time.time()
                s = wait_state(('stopped',), 20)
                log('result', step='stop_state', ok=bool(s), after_s=round(time.time() - t_stop, 2), state=s)
                ok = ok and bool(s)
                exited = wait_for(lambda: ended(), 40, 'exit')
                log('result', step='helper_exits', ok=bool(exited) and p.poll() == 0, after_s=round(time.time() - t_stop, 2),
                    exit_code=p.poll())
                ok = ok and bool(exited) and p.poll() == 0
                # What is left in the prefix once the chain is gone, without any kill?
                linger0 = time.time()
                while time.time() - linger0 < 15 and prefix_processes():
                    write_procs('linger')
                    time.sleep(1)
                left = write_procs('linger-end')
                log('result', step='nothing_left_by_itself', ok=not left, after_s=round(time.time() - linger0, 1), left=left)
            else:
                ok = False

    # End whatever still runs, as AgentHelper.shutDown does.
    if p.poll() is None:
        log('chain_still_running', after_s=round(time.time() - t_launch, 1))
        engine_stop(log)
        try:
            p.wait(20)
        except subprocess.TimeoutExpired:
            pass
        log('chain_exited', code=p.poll(), after_s=round(time.time() - t_launch, 1), note='after engine-style stop')
    left = engine_stop(log)
    stop_watch[0] = True
    time.sleep(1.2)
    proc_log.close()
    procs_path = os.path.join(outdir, 'lifetimes.json')
    with open(procs_path, 'w') as f:
        json.dump([{'command': k, 'first_s': round(v[0] - t_launch, 1), 'last_s': round(v[1] - t_launch, 1)} for k, v in seen.items()], f, indent=1)
    log('final_prefix_processes', processes=left, mailbox_state=read_state()[1])
    saved = save_chain_log(raw_log, outdir, log)
    print('\n'.join('CHAIN ' + l for l in saved if any(w in l for w in ('wscript', 'fixme', 'err:', 'Primary child', 'Gamescope WSI'))), flush=True)
    os.remove(raw_log)
    shutil.rmtree(MAILBOX, ignore_errors=True)
    shutil.rmtree(rd, ignore_errors=True)
    log('cleanup', mailbox_exists=os.path.exists(MAILBOX), runtime_dir_exists=os.path.exists(rd), verdict='PASS' if ok and not left else 'FAIL')


if __name__ == '__main__':
    main()
