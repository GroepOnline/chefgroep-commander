"""Disposable exact-binary vendor -> script -> runuser -> Herdr parent-loss probe.
Run only as root in a newly-created network namespace on Jan. No existing socket.
"""
import ctypes, hashlib, json, os, selectors, shlex, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

DETACH_FIRST='--detach-first' in sys.argv
HERDR=Path('/home/linuxbrew/.linuxbrew/Cellar/groeponline-herdr/0.8.6/bin/herdr')
FISH=Path('/home/linuxbrew/.linuxbrew/Cellar/fish/4.8.1/bin/fish')
VENDOR=Path('/root/.npm/_npx/4b4c857f6efdfb61/node_modules/@wonderwhy-er/desktop-commander')
assert os.getuid()==0
assert os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net'), 'requires_private_network_namespace'
assert hashlib.sha256(HERDR.read_bytes()).hexdigest()=='f8163eb1e4883cc0650aec9a59d8e9f99824f25b210daa3fbe48221ee1f578f7'
assert json.loads((VENDOR/'package.json').read_text())['version']=='0.2.48'
for relative,expected in {'package.json':'d40e9b7da3a027eacdee3e0232507395991037749317ef145c7c68713e4ca0d9','dist/index.js':'a4145198dc75cd34e7c7452c2054b4cc0d29e199ae1459961a17e4da25a13500','dist/terminal-manager.js':'f0fe1012640d77a297a3784ee0b672d5c6c7f4242dfcf73c613c95f985609a57'}.items():
    assert hashlib.sha256((VENDOR/relative).read_bytes()).hexdigest()==expected, 'vendor_source_changed:'+relative
assert socket.if_nameindex()==[(1,'lo')] and not [line for line in Path('/proc/net/route').read_text().splitlines() if line and not line.startswith('Iface')], 'network_namespace_not_empty'
assert ctypes.CDLL(None).prctl(36,1,0,0,0)==0
root=Path(tempfile.mkdtemp(prefix='commander-m4-ancestor-'))
os.chown(root,1000,1000)
os.chmod(root,0o700)
for name in ['home','config/herdr','state','data','cache','runtime','workspace']:
    p=root/name
    p.mkdir(parents=True,exist_ok=True,mode=0o700)
for p in root.rglob('*'):os.chown(p,1000,1000)
cfg=root/'config/herdr/config.toml'
cfg.write_text('onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n[terminal]\ndefault_shell = '+json.dumps(str(FISH))+'\nshell_mode = "non_login"\n[session]\nresume_agents_on_restore = false\n[experimental]\npane_history = false\n')
os.chown(cfg,1000,1000)
sock=root/'runtime/herdr.sock'
base_env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','TERM':'xterm-256color','HOME':str(root/'home'),'SHELL':'/bin/sh','DESKTOP_COMMANDER_DISABLE_TELEMETRY':'1'}
herdr_env={**base_env,'SHELL':str(FISH),'XDG_CONFIG_HOME':str(root/'config'),'XDG_STATE_HOME':str(root/'state'),'XDG_DATA_HOME':str(root/'data'),'XDG_CACHE_HOME':str(root/'cache'),'XDG_RUNTIME_DIR':str(root/'runtime'),'HERDR_CONFIG_PATH':str(cfg),'HERDR_SOCKET_PATH':str(sock),'HERDR_SESSION':'m4-disposable-'+root.name.rsplit('-',1)[1]}
receipt={'schema':'commander-disposable-ancestor/v1','detach_first':DETACH_FIRST,'started_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'private_root':str(root),'private_network_namespace':True,'private_home_and_xdg':True,'filesystem_namespace_isolated':False,'probe_pid':os.getpid(),'signal_receipts':[],'subreaper_for_cleanup':True,'shape_differences':['private network namespace','private config and default bindings','test subreaper instead of init adoption','no vendor remote wrapper or registered client','no non-Herdr legacy sibling workloads'],'actual_vendor_binary':True,'vendor_remote_registration':False,'valuable_state_touched':False,'events':[], 'hashes':{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in [HERDR,FISH,VENDOR/'package.json',VENDOR/'dist/index.js',VENDOR/'dist/terminal-manager.js']}}
owned={}
vendor=None
seq=0
buffer=b''
selector=selectors.DefaultSelector()

def identity(pid):
    try:
        p=Path('/proc')/str(pid)
        a=(p/'stat').read_text().rsplit(')',1)[1].split()
        return {'pid':pid,'ppid':int(a[1]),'pgid':int(a[2]),'sid':int(a[3]),'tty':int(a[4]),'start_ticks':int(a[19]),'state':a[0],'exe':os.readlink(p/'exe'),'cgroup':(p/'cgroup').read_text().splitlines()}
    except FileNotFoundError:return None
def register(pid):
    d=identity(pid)
    assert d and pid>1
    if pid in owned:assert owned[pid]['start_ticks']==d['start_ticks']
    owned[pid]=d
    return d
def gather():
    # Only descendants of this newly-created probe process can enter cleanup.
    table={}
    for p in Path('/proc').iterdir():
        if p.name.isdigit():
            d=identity(int(p.name))
            if d:table[d['pid']]=d
    selected={os.getpid()}
    for _ in range(20):
        more={p for p,d in table.items() if d['ppid'] in selected}-selected
        if not more:break
        selected|=more
    for pid in selected-{os.getpid()}:register(pid)
    return [table[p] for p in sorted(selected-{os.getpid()})]
def details(pid):
    d=identity(pid)
    if not d:return None
    fds=[]
    for fd in (Path('/proc')/str(pid)/'fd').iterdir():
        try:
            target=os.readlink(fd)
            info=dict(x.split(':',1) for x in (fd.parent.parent/'fdinfo'/fd.name).read_text().splitlines() if ':' in x)
            v={'fd':int(fd.name),'target':target if target.startswith(('/dev/','pipe:[','socket:[')) else 'private_file','ino':info.get('ino','').strip(),'mnt_id':info.get('mnt_id','').strip()}
            if 'tty-index' in info:v['tty_index']=int(info['tty-index'])
            fds.append(v)
        except FileNotFoundError:pass
    d['fds']=fds
    return d
def signal_owned(pid,sig):
    now=identity(pid)
    assert pid in owned
    if now:
        assert now['start_ticks']==owned[pid]['start_ticks']
        receipt['signal_receipts'].append({'target':now,'signal':int(sig),'scope':'single_pid'})
        os.kill(pid,sig)
def rpc(method,params):
    global seq,buffer
    seq+=1
    assert vendor and vendor.poll() is None
    vendor.stdin.write((json.dumps({'jsonrpc':'2.0','id':seq,'method':method,'params':params})+'\n').encode())
    vendor.stdin.flush()
    until=time.monotonic()+20
    while time.monotonic()<until:
        while b'\n' in buffer:
            line,buffer=buffer.split(b'\n',1)
            try:d=json.loads(line)
            except json.JSONDecodeError:continue
            if d.get('id')==seq:
                assert 'error' not in d,'rpc_error:'+method
                return d['result']
        assert vendor.poll() is None,'vendor_exited_during_rpc'
        if selector.select(.2):
            chunk=os.read(vendor.stdout.fileno(),65536)
            assert chunk,'vendor_stdout_closed'
            buffer+=chunk
            assert len(buffer)<2*1024*1024
    raise AssertionError('rpc_timeout:'+method)
def cli(*args):
    cmd=['/usr/sbin/runuser','-u','jan','--','/usr/bin/env','-i',*[k+'='+v for k,v in herdr_env.items()],str(HERDR),*args]
    r=subprocess.run(cmd,cwd=root/'workspace',capture_output=True,timeout=6)
    assert r.returncode==0,'private_cli_failed:'+str(args[:2])+':'+r.stderr.decode()[:180]
    try:d=json.loads(r.stdout)
    except json.JSONDecodeError:return r.stdout.decode()
    return d.get('result',d) if isinstance(d,dict) else d
def panes():
    d=cli('pane','list')
    return d.get('panes',d.get('items',[])) if isinstance(d,dict) else d
def marker(pane,index,phase,initialize=False):
    f=root/('marker-'+str(index)+'-'+phase)
    cmd=('set -g M4_ANCESTOR_MARK synthetic-'+str(index)+'; ' if initialize else '')+"printf '%s:%s' $fish_pid $M4_ANCESTOR_MARK > "+shlex.quote(str(f))
    cli('pane','run',pane,cmd)
    until=time.monotonic()+4
    while not f.exists():
        assert time.monotonic()<until,'marker_timeout'
        time.sleep(.05)
    value=f.read_text()
    pid=int(value.split(':')[0])
    assert value.endswith(':synthetic-'+str(index))
    register(pid)
    return {'pid':pid,'value':value,'file':str(f),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()}
def same_identity(a,b):return b is not None and all(a[k]==b[k] for k in ['pid','start_ticks','pgid','sid','tty','exe','cgroup'])

try:
    log=open(root/'private-vendor.log','wb')
    vendor=subprocess.Popen(['/usr/bin/node',str(VENDOR/'dist/index.js'),'--no-onboarding'],env=base_env,cwd=root/'workspace',stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=log,start_new_session=True)
    register(vendor.pid)
    selector.register(vendor.stdout,selectors.EVENT_READ)
    init=rpc('initialize',{'protocolVersion':'2024-11-05','capabilities':{},'clientInfo':{'name':'m4-disposable','version':'1'}})
    vendor.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    vendor.stdin.flush()
    start_herdr=shlex.join(['/usr/sbin/runuser','-u','jan','--','/usr/bin/env','-i',*[k+'='+v for k,v in herdr_env.items()],str(HERDR)])
    start_herdr='stty rows 52 cols 190; exec '+start_herdr
    command='exec '+shlex.join(['/usr/bin/script','-qefc',start_herdr,'/dev/null'])
    result=rpc('tools/call',{'name':'start_process','arguments':{'command':command,'timeout_ms':1000,'shell':'/bin/bash'}})
    assert not result.get('isError'), 'vendor_start_failed'
    until=time.monotonic()+10
    while not sock.exists():
        assert time.monotonic()<until,'private_herdr_socket_timeout'
        time.sleep(.1)
    listed=panes()
    while len(listed)<5:
        cli('workspace','create','--cwd',str(root/'workspace'),'--label','m4-'+str(len(listed)),'--',str(FISH),'--no-config')
        listed=panes()
    assert len(listed)==5,'unexpected_pane_count'
    before=[marker(p['pane_id'],i,'before',True) for i,p in enumerate(listed)]
    tree=gather()
    byid={p['pid']:p for p in tree}
    shell=identity(before[0]['pid'])
    server=register(shell['ppid'])
    client=register(server['ppid'])
    runuser=register(client['ppid'])
    script=register(runuser['ppid'])
    assert script['ppid']==vendor.pid and script['exe']=='/usr/bin/script'
    assert runuser['exe']=='/usr/sbin/runuser' and client['exe']==str(HERDR) and server['exe']==str(HERDR)
    assert server['sid']==server['pid'] and server['tty']==0
    server_before=details(server['pid'])
    masters=[f for f in server_before['fds'] if 'tty_index' in f]
    assert len(masters)==5 and all(f['target']=='/dev/null' for f in server_before['fds'] if f['fd']<3)
    before_shells=[details(v['pid']) for v in before]
    receipt['events'].append({'step':'qualified_before','tree':tree,'vendor':details(vendor.pid),'script':details(script['pid']),'runuser':details(runuser['pid']),'client':details(client['pid']),'server':server_before,'shells':before_shells,'marker_hashes':[m['sha256'] for m in before]})
    if DETACH_FIRST:
        defaults=cli('--default-config')
        assert isinstance(defaults,str) and 'default: \"ctrl+a\"' in defaults, 'installed_prefix_not_confirmed'
        receipt['detach_binding']={'prefix':'ctrl+a','action':'prefix+q','source':'installed_binary_default_config','default_config_sha256':hashlib.sha256(defaults.encode()).hexdigest()}
        tools=rpc('tools/list',{})['tools']
        schema=next(t['inputSchema'] for t in tools if t['name']=='interact_with_process')
        fields=schema['properties']
        input_key='input' if 'input' in fields else 'text'
        assert input_key in fields
        detached=rpc('tools/call',{'name':'interact_with_process','arguments':{'pid':script['pid'],input_key:'\x01q','timeout_ms':1000}})
        assert not detached.get('isError'),'detach_rpc_error'
        until=time.monotonic()+4
        while identity(client['pid']):
            assert time.monotonic()<until,'client_detach_timeout'
            time.sleep(.05)
        detached_markers=[marker(p['pane_id'],i,'detached') for i,p in enumerate(listed)]
        assert all(same_identity(a,identity(b['pid'])) for a,b in zip(before_shells,detached_markers))
        assert same_identity(server,identity(server['pid']))
        receipt['events'].append({'step':'documented_client_detach','client_gone':True,'same_server':True,'same_shells_and_markers':True,'server':details(server['pid'])})
    # Remove exactly the test-created vendor PID, never a PGID or cgroup.
    assert same_identity(owned[vendor.pid],identity(vendor.pid)) and identity(vendor.pid)['ppid']==os.getpid()
    if not DETACH_FIRST:assert same_identity(script,identity(script['pid'])) and identity(script['pid'])['ppid']==vendor.pid
    signal_owned(vendor.pid,signal.SIGTERM)
    vendor.wait(timeout=5)
    time.sleep(.5)
    after_vendor=[marker(p['pane_id'],i,'after-vendor') for i,p in enumerate(listed)]
    server_after=details(server['pid'])
    assert same_identity(server,server_after)
    assert [f for f in server_after['fds'] if 'tty_index' in f]==masters,'pty_master_changed'
    assert all(same_identity(a,identity(b['pid'])) for a,b in zip(before_shells,after_vendor))
    receipt['events'].append({'step':'vendor_pid_removed','signal':'SIGTERM','vendor_exit':vendor.returncode,'same_server':True,'same_pty_masters':True,'same_shells_and_markers':True,'direct_herdr_reconnect':True,'vendor_protocol_connection_survives':False,'server':server_after,'wrapper_states':[identity(p['pid']) for p in [script,runuser,client]]})
    # Also test loss of the expendable launch PTY wrapper, while retaining server.
    gather()
    wrapper_now=identity(script['pid'])
    if wrapper_now:
        assert same_identity(script,wrapper_now) and wrapper_now['ppid']==os.getpid(), 'wrapper_identity_or_reparent_mismatch'
        signal_owned(script['pid'],signal.SIGTERM)
    else:
        receipt['events'].append({'step':'script_already_exited_after_vendor_loss'})
    time.sleep(.5)
    after_wrapper=[marker(p['pane_id'],i,'after-wrapper') for i,p in enumerate(listed)]
    server_final=details(server['pid'])
    assert same_identity(server,server_final)
    assert [f for f in server_final['fds'] if 'tty_index' in f]==masters
    assert all(same_identity(a,identity(b['pid'])) for a,b in zip(before_shells,after_wrapper))
    receipt['events'].append({'step':'wrapper_absence_verified','signal_sent':wrapper_now is not None,'same_server':True,'same_pty_masters':True,'same_shells_and_markers':True,'direct_herdr_reconnect':True,'server':server_final,'wrapper_states':[identity(p['pid']) for p in [script,runuser,client]]})
    # Reattach a fresh TUI over Herdr's separate client socket, with no vendor.
    tui_log=open(root/'private-new-client.log','wb')
    fresh_client=subprocess.Popen(['/usr/bin/script','-qefc',start_herdr,'/dev/null'],env=base_env,cwd=root/'workspace',stdin=subprocess.PIPE,stdout=tui_log,stderr=tui_log,start_new_session=True)
    register(fresh_client.pid)
    time.sleep(.6)
    gather()
    reconnected=[marker(p['pane_id'],i,'new-tui') for i,p in enumerate(listed)]
    assert all(same_identity(a,identity(b['pid'])) for a,b in zip(before_shells,reconnected))
    client_log=root/'config/herdr/sessions'/herdr_env['HERDR_SESSION']/'herdr-client.log'
    handshake_lines=[line for line in client_log.read_text().splitlines() if 'handshake succeeded' in line]
    assert len(handshake_lines)>=2, 'fresh_tui_handshake_not_proven'
    assert same_identity(server,identity(server['pid']))
    receipt['events'].append({'step':'new_tui_without_vendor','same_server':True,'same_shells_and_markers':True,'successful_tui_handshakes':len(handshake_lines),'new_wrapper':identity(fresh_client.pid)})
    receipt['result']='pass'
except BaseException as e:
    receipt['result']='fail'
    receipt['error_type']=type(e).__name__
    receipt['error']=str(e)[:500]
    receipt['failure_snapshot']=[details(pid) for pid in owned if identity(pid)]
finally:
    # Cleanup solely this probe's captured descendants, qualified by start ticks.
    gather()
    try:
        if sock.exists():cli('server','stop')
    except BaseException:pass
    for pid in list(owned):
        if identity(pid):signal_owned(pid,signal.SIGKILL)
    if vendor:
        try:vendor.wait(timeout=3)
        except subprocess.TimeoutExpired:pass
    until=time.monotonic()+4
    while time.monotonic()<until:
        try:
            pid,_=os.waitpid(-1,os.WNOHANG)
            if pid==0:time.sleep(.03)
        except ChildProcessError:break
    receipt['remaining_owned_processes']=[identity(pid) for pid in owned if identity(pid)]
    if receipt['remaining_owned_processes']:receipt['result']='fail'
    receipt['finished_at']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
    print(json.dumps(receipt,indent=2))
    raise SystemExit(0 if receipt['result']=='pass' else 2)
