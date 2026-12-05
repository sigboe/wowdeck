import glob,os,json,time,signal
base=os.path.expanduser('~/.local/share/Steam/steamapps/compatdata/3988958903')
for i in range(145):
 procs=[]
 for p in glob.glob('/proc/[0-9]*/environ'):
  try:
   e=open(p,'rb').read().split(b'\0')
   if any(base.encode() in v for v in e if v.startswith((b'WINEPREFIX=',b'STEAM_COMPAT_DATA_PATH='))):
    procs.append({'pid':int(p.split('/')[2]),'cmd':open(p.replace('environ','cmdline'),'rb').read().replace(b'\0',b' ').decode(errors='replace')})
  except OSError:pass
 state=None
 try:state=json.loads(open(base+'/wowdeck-agent/state','r',encoding='utf-16').read())
 except (OSError,ValueError):pass
 print(json.dumps({'at':time.time(),'procs':procs,'state':state,'mailbox':os.path.isdir(base+'/wowdeck-agent')}),flush=True)
 time.sleep(1)
