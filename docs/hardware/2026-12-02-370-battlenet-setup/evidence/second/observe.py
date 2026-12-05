import os,glob,time,json,signal
base=os.path.expanduser('~/.local/share/Steam/steamapps/compatdata')
for i in range(600):
 procs=[]
 for p in glob.glob('/proc/[0-9]*/environ'):
  try:
   env=open(p,'rb').read().split(b'\0'); tags=[e.decode(errors='replace') for e in env if e.startswith((b'STEAM_COMPAT_DATA_PATH=',b'WINEPREFIX='))]
   if any('/compatdata/' in e and '/3434826859' not in e for e in tags):
    procs.append({'pid':int(p.split('/')[2]),'cmd':open(p.replace('environ','cmdline'),'rb').read().replace(b'\0',b' ').decode(errors='replace'),'tags':tags})
  except OSError:pass
 files=[]
 for d in glob.glob(base+'/*/wowdeck-setup'):
  for f in glob.glob(d+'/*'):
   files.append({'path':f,'size':os.path.getsize(f),'readable':os.access(f,os.R_OK)})
 print(json.dumps({'at':time.time(),'procs':procs,'files':files}),flush=True)
 os.kill(1887,signal.SIGUSR2)
 time.sleep(1)
