import os,glob,subprocess
for p in glob.glob('/proc/[0-9]*/comm'):
 try:
  if open(p).read().strip()=='wowdeck-x86_64':
   env=dict(x.decode().split('=',1) for x in open(p.replace('comm','environ'),'rb').read().split(b'\0') if b'=' in x)
   break
 except OSError:pass
keep={k:env[k] for k in ['HOME','PATH','USER','LOGNAME','LANG','LC_ALL'] if k in env}
s=os.path.expanduser('~/.local/share/Steam');root=s+'/steamapps/compatdata/2988580302';r=s+'/steamapps/common/SteamLinuxRuntime_4';p=s+'/steamapps/common/Proton - Experimental'
keep.update(STEAM_COMPAT_DATA_PATH=root,STEAM_COMPAT_CLIENT_INSTALL_PATH=s,STEAM_COMPAT_TOOL_PATHS=p+':'+r,PROTON_USE_XALIA='0')
import shutil
shutil.rmtree(root)
cmd=['/run/current-system/sw/bin/steam-run',r+'/_v2-entry-point','--verb=waitforexitandrun','--',p+'/proton','waitforexitandrun','cmd.exe','/c','ver']
print('Reproduce exact PrefixRunner command after failed RPC',cmd,flush=True)
a=subprocess.run(cmd,env=keep,cwd=env['HOME'],timeout=60,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
print('exit',a.returncode); print(a.stdout.decode(errors='replace'))
