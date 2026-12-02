"""Run a command under a Linux child reaper in a container without one."""

import ctypes
import os
import signal
import subprocess
import sys


def main():
    if sys.platform != "linux" or len(sys.argv) < 2:
        sys.exit("Usage on Linux: python3 scripts/run-with-child-reaper.py COMMAND [ARGS...]")

    libc = ctypes.CDLL(None, use_errno=True)
    pr_set_child_subreaper = 36
    if libc.prctl(pr_set_child_subreaper, 1, 0, 0, 0) != 0:
        sys.exit(f"Could not register a Linux child reaper: {os.strerror(ctypes.get_errno())}")

    child = subprocess.Popen(sys.argv[1:])

    def forward_termination(number, _frame):
        try:
            os.kill(child.pid, number)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, forward_termination)
    signal.signal(signal.SIGINT, forward_termination)

    # Keep reaping adopted descendants until the requested command returns.
    # A managed dev server can stay alive after a detached launch returns.
    while True:
        pid, status = os.wait()
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main())
