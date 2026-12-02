import glob,os,struct,json,signal
ids=[4100449441,3252165759,3220687197]; keep=3988958903; root=os.path.expanduser('~/.local/share/Steam')
for f in glob.glob(root+'/userdata/*/config/shortcuts.vdf'):
 b=open(f,'rb').read(); print('shortcuts',f,{str(i):b'\x02appid\0'+struct.pack('<I',i) in b for i in ids+[keep,3434826859]})
print('removed test prefixes', {i:os.path.exists(root+'/steamapps/compatdata/'+str(i)) for i in ids})
print('kept launcher',os.path.isfile(root+'/steamapps/compatdata/'+str(keep)+'/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe'))
print('Classic launcher',os.path.isfile(root+'/steamapps/compatdata/3434826859/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe'))
print('setup dir',os.path.exists(root+'/steamapps/compatdata/'+str(keep)+'/wowdeck-setup'))
print('Experimental restored',os.path.isfile(root+'/steamapps/common/Proton - Experimental/proton'))
print('prefix registry',json.load(open('/var/lib/decky-loader/data/wowdeck/state.json')).get('installWowPrefixes'))
left=[];wow=[]
for f in glob.glob('/proc/[0-9]*/cmdline'):
 try:
  c=open(f,'rb').read().replace(b'\0',b' ').decode(errors='replace');env=open(f.replace('cmdline','environ'),'rb').read().split(b'\0')
  if any(any(str(i).encode() in e for i in ids+[keep]) for e in env if e.startswith((b'WINEPREFIX=',b'STEAM_COMPAT_DATA_PATH='))):left.append((f,c))
  if c.startswith(('C:\\','Z:\\')) and any(n.lower() in c.lower() for n in ['Wow.exe','WowClassic.exe']):wow.append((f,c))
  if c.strip()=='python3 /tmp/wow370-second-observe.py':os.kill(int(f.split('/')[2]),signal.SIGTERM)
 except OSError:pass
print('leftover test processes',left);print('WoW running',wow)
