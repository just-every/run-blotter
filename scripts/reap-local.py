"""Run a local command under a child reaper in Linux containers."""

import ctypes
import os
import signal
import subprocess
import sys

if sys.platform != 'linux' or len(sys.argv) < 2:
    sys.exit('Usage on Linux: python3 scripts/reap-local.py COMMAND [ARG ...]')

# PR_SET_CHILD_SUBREAPER adopts orphaned descendants before container PID 1.
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(36, 1, 0, 0, 0):
    raise OSError(ctypes.get_errno(), 'Could not enable child reaping')

child = subprocess.Popen(sys.argv[1:], start_new_session=True)


def forward_signal(signum, _frame):
    try:
        os.kill(child.pid, signum)
    except ProcessLookupError:
        pass


signal.signal(signal.SIGINT, forward_signal)
signal.signal(signal.SIGTERM, forward_signal)

while True:
    pid, status = os.wait()
    if pid == child.pid:
        child.returncode = os.waitstatus_to_exitcode(status)
        sys.exit(child.returncode if child.returncode >= 0 else 128 - child.returncode)
