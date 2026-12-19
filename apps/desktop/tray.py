#!/usr/bin/python3
import ctypes
import json
import html
import shutil
from urllib.parse import quote
import os
import pathlib
import socket
import subprocess

import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib

brand = json.loads((pathlib.Path(__file__).resolve().parents[2] / 'packages/protocol/brand.json').read_text())
name = brand['name']
root = pathlib.Path(os.environ['COLLAB_NODE_DIR'])
exe = str(pathlib.Path.home() / '.local/bin/collab')
lib = ctypes.CDLL('libayatana-appindicator3.so.1')
lib.app_indicator_new.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
lib.app_indicator_new.restype = ctypes.c_void_p
lib.app_indicator_set_status.argtypes = [ctypes.c_void_p, ctypes.c_int]
lib.app_indicator_set_menu.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
indicator = lib.app_indicator_new(b'collab', name.encode(), 0)
menu = Gtk.Menu()
lib.app_indicator_set_menu(indicator, hash(menu))
lib.app_indicator_set_status(indicator, 1)
previous = None
notice_file = root / 'task-notifications.enabled'
notice_device = None
notice_cursor = {}
notices_enabled = False
latest_task = None
notifier = shutil.which('notify-send')
notice_labels = {
    'done': '任务已完成',
    'review': '任务待验收',
    'failed': '执行失败',
    'unknown': '任务状态待核对',
    'waiting': '任务等待继续',
    'limit': '任务等待继续',
}

def toggle_notices(device):
    global notice_device, previous
    if notices_enabled:
        notice_file.unlink(missing_ok=True)
    else:
        notice_file.write_text(device)
    # Take a fresh baseline so enabling alerts cannot replay the IPC backlog.
    notice_device = previous = None
    refresh()

def consume_notices(data):
    global notice_device, notices_enabled, latest_task
    initial = data['id'] != notice_device
    if initial:
        notice_cursor.clear()
        latest_task = None
        notice_device = data['id']
        notices_enabled = notice_file.is_file() and notice_file.read_text() == notice_device
    changes = {}
    for event in data.get('notices', []):
        task, seq = event['taskId'], event['seq']
        if event['kind'] not in notice_labels or seq <= notice_cursor.get(task, 0):
            continue
        notice_cursor[task] = seq
        changes[task] = event
    if initial or not notices_enabled or not notifier:
        return
    for event in changes.values():
        latest_task = event['taskId']
        project = ' '.join(event['project'].split())[:80]
        run(notifier, '--app-name=' + name, '--icon=' + name, '--',
            name + ' · ' + notice_labels[event['kind']], html.escape(project))

def run(*args):
    subprocess.Popen(args)

def item(text, action=None):
    entry = Gtk.MenuItem(label=text)
    if action:
        entry.connect('activate', lambda _: action())
    else:
        entry.set_sensitive(False)
    menu.append(entry)

def confirm(message, *command):
    if subprocess.call(['zenity','--question','--title=' + name,'--text='+message]) == 0:
        run(*command)

def change_startup(enabled):
    global previous
    subprocess.run(['systemctl','--user','disable' if enabled else 'enable','collab-node.service','collab-tray.service'],check=True)
    previous = None

def status():
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(1)
        try:
            client.connect(str(root / 'assistant.sock'))
            client.sendall(b'{"op":"status"}\n')
            return json.loads(client.makefile().readline())['result']
        except (OSError, KeyError):
            return None

def refresh():
    global previous
    data = status()
    if previous == data and menu.get_children():
        return True
    previous = data
    for entry in menu.get_children():
        menu.remove(entry)
    if not data:
        item(name + ' · 执行端未连接')
        item(brand['slogan'])
        item('启动执行端',lambda:run('systemctl','--user','start','collab-node.service'))
    else:
        url = data['url']
        jobs = data['jobs']
        state = '离线' if not data['online'] else '暂停接单' if data['paused'] else '忙碌' if jobs else '在线'
        item(name + ' · '+state+' · '+data['owner'])
        item(brand['slogan'])
        if data.get('passwordless') and data['online']:
            item('免密登录工作台',lambda:run(exe,'login'))
        item('打开总聊',lambda:run('xdg-open',url+'/#general'))
        item('用文件夹新建任务…',lambda:run(exe,'choose'))
        item('从目录加入房间…',lambda:run(exe,'choose-room'))
        item('打开收件目录',lambda:run(exe,'inbox'))
        item('我的设备',lambda:run('xdg-open',url+'/#devices'))
        consume_notices(data)
        if notifier:
            item('关闭任务通知' if notices_enabled else '开启任务通知',
                 lambda:toggle_notices(data['id']))
        else:
            item('任务通知需要 notify-send')
        if latest_task:
            item('打开最近任务提醒', lambda:run('xdg-open',url+'/#'+quote(latest_task, safe='')))
        menu.append(Gtk.SeparatorMenuItem())
        for job in jobs:
            label = job['project']+' / '+job['agent']+' · '+('排队' if job['waiting'] else '运行中')
            item(label,lambda j=job:run('xdg-open',url+'/#'+j['taskId']))
            if not job['waiting']:
                item('停止此成员 · '+job['id'][:8],lambda j=job:confirm('停止这个成员及其排队消息？',exe,'stop',j['id']))
        item('恢复接单' if data['paused'] else '暂停接新任务',lambda:run(exe,'resume' if data['paused'] else 'pause'))
        item('解除设备绑定…',lambda:confirm('撤销当前设备授权，并停止托管会话？',exe,'unbind','--yes'))
    enabled = subprocess.call(['systemctl','--user','is-enabled','--quiet','collab-tray.service']) == 0
    item('关闭自动启动' if enabled else '开启自动启动',lambda:change_startup(enabled))
    item('退出托盘，保持执行端运行',Gtk.main_quit)
    menu.show_all()
    return True

refresh()
GLib.timeout_add_seconds(4,refresh)
Gtk.main()
