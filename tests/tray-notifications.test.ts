import { test } from 'node:test'
import { execFileSync } from 'node:child_process'

// Replace the GTK loop, process launcher and IPC; this must never show a real notification.
test('托盘提醒默认关闭、按设备去重、跳过旧消息并限制桌面内容', () => {
  execFileSync('python3', [
    '-c',
    String.raw`
import os, pathlib, runpy, tempfile
from unittest.mock import patch,MagicMock
with tempfile.TemporaryDirectory(prefix='collab-tray-test-') as temp:
    os.environ['COLLAB_NODE_DIR']=temp
    gtk=MagicMock()
    glib=MagicMock()
    path='apps/desktop/tray.py'
    with patch.dict('sys.modules', {'gi':MagicMock(), 'gi.repository':MagicMock(Gtk=gtk, GLib=glib)}), \
            patch('ctypes.CDLL'), patch('shutil.which', return_value='/test/notify-send'), \
            patch('subprocess.call',return_value=0), patch('subprocess.Popen') as launch:
        data={'id':'host','url':'https://localhost','jobs':[],'owner':'so','online':True,'paused':False,'notices':[]}
        def start():
            ctx=runpy.run_path(path)['refresh'].__globals__
            ctx['status']=lambda:data.copy()
            ctx['refresh']()
            return ctx
        ctx=start()
        def push(seq,kind='review'):
            data['notices'].append(dict(taskId='r',project='--foo <B> & ; $(a)',kind=kind,seq=seq,goal='NO_SECRET'))
            ctx['consume_notices'](data)
        assert not ctx['notices_enabled']
        push(1)
        ctx['toggle_notices']('host')
        assert ctx['notices_enabled'] and not launch.called
        push(2)
        assert launch.call_count==1
        args=launch.call_args.args[0]
        assert args[0]=='/test/notify-send' and '--' in args
        assert args[-1]=='--foo &lt;B&gt; &amp; ; $(a)'
        assert all('NO_SECRET' not in arg for arg in args)
        assert '待验收' in args[-2]
        push(2)
        push(1)
        ctx=start()
        assert ctx['notices_enabled'] and launch.call_count==1
        push(3,'done')
        assert launch.call_count==2 and '已完成' in launch.call_args.args[0][-2]
        data['id']='different'
        push(4)
        push(5)
        assert not ctx['notices_enabled'] and launch.call_count==2
        ctx['toggle_notices']('different')
        push(6,'failed')
        assert launch.call_count==3
        ctx['toggle_notices']('different')
        push(7,'waiting')
        assert not ctx['notices_enabled'] and launch.call_count==3
`,
  ])
})
