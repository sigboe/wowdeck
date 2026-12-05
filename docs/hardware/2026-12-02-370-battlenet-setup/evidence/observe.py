import os,glob,time,json
root=os.path.expanduser('~/.local/share/Steam/steamapps/compatdata/2938141385')
for i in range(180):
 procs=[]
 for p in glob.glob('/proc/[0-9]*/environ'):
  try:
   env=open(p,'rb').read().split(b'\0')
   if any(b'2938141385' in e for e in env if e.startswith((b'STEAM_COMPAT_DATA_PATH=',b'WINEPREFIX='))):
    procs.append({'pid':p.split('/')[2],'cmd':open(p.replace('environ','cmdline'),'rb').read().replace(b'\0',b' ').decode(errors='replace'),'prefix':[e.decode(errors='replace') for e in env if e.startswith((b'STEAM_COMPAT_DATA_PATH=',b'WINEPREFIX='))]})
  except (OSError,ProcessLookupError):pass
 installer=root+'/wowdeck-setup/Battle.net-Setup.exe'
 print(json.dumps({'at':time.time(),'processes':procs,'installerBytes':os.path.getsize(installer) if os.path.exists(installer) else None,'launcher':os.path.isfile(root+'/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe')}),flush=True)
 time.sleep(1)
