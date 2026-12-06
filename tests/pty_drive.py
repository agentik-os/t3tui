# Drive a command in a real pty, feed keys, print the rendered screen (pyte).
# usage: uv run --with pyte python tests/pty_drive.py COLS ROWS "cmd" step...   step = keys (\r, \x1b, ...) or @sleep
import os, pty, sys, time, select, struct, fcntl, termios, pyte, codecs
cols, rows, cmd, steps = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4:]
screen = pyte.Screen(cols, rows); stream = pyte.ByteStream(screen)
pid, fd = pty.fork()
if pid == 0:
    os.environ['TERM'] = 'xterm-256color'
    os.execvp('/bin/zsh', ['/bin/zsh', '-c', cmd])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
def pump(t):
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: data = os.read(fd, 65536)
            except OSError: return
            stream.feed(data)
def dump(label):
    print(f'===== {label}')
    for l in screen.display: print(l.rstrip())
pump(2.5); dump('start')
for s in steps:
    if s.startswith('@'): pump(float(s[1:])); dump(f'after {s}'); continue
    data = s[4:].encode('utf8') if s.startswith('raw:') else s.encode('latin-1','ignore').decode('unicode_escape').encode('utf8')
    os.write(fd, data); pump(1.2); dump(f'key {s!r}')
os.kill(pid, 9)
