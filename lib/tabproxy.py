#!/usr/bin/env python3
"""t3tui tab proxy: runs a terminal program (claude attach, hermes, codex...) in a
pseudo-terminal and turns Tab into "back to the t3tui menu".

  Tab            -> leave the program and return to the menu (exit code 100)
  Tab Tab (fast) -> send one literal Tab to the program
  Shift+Tab, Esc and every other key pass through untouched.

On "menu" the child gets SIGHUP, exactly like closing the terminal window:
`claude attach` detaches (the background session keeps running), Hermes keeps
its conversation in state.db and can be resumed.
"""
import os, pty, select, signal, sys, termios, time, tty, fcntl, struct, errno

DOUBLE = float(os.environ.get('T3TUI_TAB_MS', '350')) / 1000.0
MENU_RC = 100
TAB_SEQS = (b'\x1b[9u', b'\x1b[9;1u')  # kitty keyboard protocol forms of a plain Tab

def winsize(fd):
    try:
        return fcntl.ioctl(fd, termios.TIOCGWINSZ, b'\0' * 8)
    except OSError:
        return struct.pack('HHHH', 24, 80, 0, 0)

def main():
    argv = sys.argv[1:]
    if argv and argv[0] == '--':
        argv = argv[1:]
    if not argv:
        print('usage: tabproxy.py -- CMD [ARGS...]', file=sys.stderr)
        return 2
    stdin = sys.stdin.fileno(); stdout = sys.stdout.fileno()
    pid, master = pty.fork()
    if pid == 0:
        try:
            os.execvp(argv[0], argv)
        except OSError as e:
            os.write(2, f'tabproxy: {argv[0]}: {e}\n'.encode())
            os._exit(127)
    fcntl.ioctl(master, termios.TIOCSWINSZ, winsize(stdin))
    def on_winch(*_):
        try:
            fcntl.ioctl(master, termios.TIOCSWINSZ, winsize(stdin))
            os.kill(pid, signal.SIGWINCH)
        except OSError:
            pass
    signal.signal(signal.SIGWINCH, on_winch)
    old = termios.tcgetattr(stdin)
    tty.setraw(stdin)
    pending = None      # time of a Tab waiting to know if a second one follows
    pasting = False
    rc = None
    def to_menu():
        try:
            os.killpg(os.getpgid(pid), signal.SIGHUP)
        except OSError:
            try: os.kill(pid, signal.SIGHUP)
            except OSError: pass
        return MENU_RC
    try:
        while rc is None:
            timeout = None
            if pending is not None:
                timeout = max(0.0, pending + DOUBLE - time.monotonic())
            try:
                r, _, _ = select.select([stdin, master], [], [], timeout)
            except InterruptedError:
                continue
            if pending is not None and time.monotonic() - pending >= DOUBLE and stdin not in r:
                rc = to_menu(); break
            if master in r:
                try:
                    data = os.read(master, 65536)
                except OSError as e:
                    data = b''
                if not data:
                    break
                os.write(stdout, data)
            if stdin in r:
                data = os.read(stdin, 4096)
                if not data:
                    break
                out = bytearray(); i = 0
                while i < len(data):
                    rest = data[i:]
                    if pasting:
                        end = rest.find(b'\x1b[201~')
                        if end < 0:
                            out += rest; break
                        out += rest[:end + 6]; i += end + 6; pasting = False; continue
                    if rest.startswith(b'\x1b[200~'):
                        pasting = True; out += b'\x1b[200~'; i += 6; continue
                    tab_len = 1 if rest[:1] == b'\t' else next((len(s) for s in TAB_SEQS if rest.startswith(s)), 0)
                    if tab_len:
                        i += tab_len
                        if pending is not None:
                            pending = None; out += b'\t'
                        else:
                            pending = time.monotonic()
                        continue
                    if pending is not None:   # Tab followed by another key: Tab meant "menu"
                        rc = to_menu(); out = bytearray(); break
                    out += rest[:1]; i += 1
                if out:
                    os.write(master, bytes(out))
    finally:
        termios.tcsetattr(stdin, termios.TCSAFLUSH, old)
    # reap the child (give it a moment to exit after SIGHUP)
    deadline = time.monotonic() + 3
    status = None
    while time.monotonic() < deadline:
        try:
            p, st = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            break
        if p:
            status = st; break
        time.sleep(0.05)
    else:
        try: os.kill(pid, signal.SIGTERM)
        except OSError: pass
    try: os.close(master)
    except OSError: pass
    if rc is not None:
        return rc
    if status is not None and os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    return 0

if __name__ == '__main__':
    sys.exit(main())
