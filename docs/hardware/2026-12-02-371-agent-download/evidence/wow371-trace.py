import os,glob,subprocess,tempfile,shutil,time,signal,json
for f in glob.glob('/proc/[0-9]*/comm'):
 try:
  if open(f).read().strip()=='wowdeck-x86_64':
   env=dict(x.decode().split('=',1) for x in open(f.replace('comm','environ'),'rb').read().split(b'\0') if b'=' in x);break
 except OSError:pass
keep={k:env[k] for k in ['HOME','PATH','USER','LOGNAME','LANG','LC_ALL'] if k in env}
s=os.path.expanduser('~/.local/share/Steam');root=s+'/steamapps/compatdata/3988958903';r=s+'/steamapps/common/SteamLinuxRuntime_4';p=s+'/steamapps/common/Proton - Experimental';mail=root+'/wowdeck-agent'
os.makedirs(mail,exist_ok=True);shutil.copy('/tmp/wow371-agent-helper.jscript',mail+'/agent-helper.js')
rd=tempfile.mkdtemp(prefix='wowdeck-headless-')
keep.update(STEAM_COMPAT_DATA_PATH=root,STEAM_COMPAT_CLIENT_INSTALL_PATH=s,STEAM_COMPAT_TOOL_PATHS=p+':'+r,PROTON_USE_XALIA='0',WINEDEBUG='+wscript,+jscript',XDG_RUNTIME_DIR=rd)
win=lambda f:'Z:'+f.replace('/','\\')
cmd=['/run/current-system/sw/bin/gamescope','--backend','headless','-w','640','-h','480','--','/run/current-system/sw/bin/steam-run',r+'/_v2-entry-point','--verb=run','--',p+'/proton','run','C:\\windows\\system32\\cscript.exe','//nologo','//E:JScript',win(mail+'/agent-helper.js'),win(mail)]
cmd=cmd[:-5]+['cmd.exe','/c', 'cscript.exe //nologo //E:JScript '+win(mail+'/agent-helper.js')+' '+win(mail)+' > '+win(mail+'/console.txt')+' 2>&1']
print('Diagnostic command with Wine console redirected to file',cmd,flush=True)
try:
 a=subprocess.run(cmd,env=keep,cwd=env['HOME'],timeout=105,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
 print('exit',a.returncode);print(a.stdout.decode(errors='replace'))
except subprocess.TimeoutExpired as e:print('timeout',e.stdout.decode(errors='replace') if e.stdout else '')
try:print('mailbox state',open(mail+'/state',encoding='utf-16').read())
except OSError:print('mailbox state absent')
try:print('Wine console',open(mail+'/console.txt','rb').read().decode(errors='replace'))
except OSError:print('Wine console absent')
# End this diagnostic's prefix processes, like PrefixRunner.stop; no unrelated processes.
for sig in [signal.SIGTERM,signal.SIGKILL]:
 for f in glob.glob('/proc/[0-9]*/environ'):
  try:
   e=open(f,'rb').read().split(b'\0')
   if any(root.encode() in v for v in e if v.startswith((b'WINEPREFIX=',b'STEAM_COMPAT_DATA_PATH='))):os.kill(int(f.split('/')[2]),sig)
  except OSError:pass
 time.sleep(1)
shutil.rmtree(mail,ignore_errors=True);shutil.rmtree(rd,ignore_errors=True)
