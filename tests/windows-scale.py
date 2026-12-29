"""Run one local T17 benchmark under a Windows x64 job-wide commit limit."""

import argparse
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


class BasicLimits(c.Structure):
    _fields_ = [
        ("ProcessTime", c.c_longlong),
        ("JobTime", c.c_longlong),
        ("LimitFlags", w.DWORD),
        ("MinimumWorkingSetSize", c.c_size_t),
        ("MaximumWorkingSetSize", c.c_size_t),
        ("ActiveProcessLimit", w.DWORD),
        ("Affinity", c.c_size_t),
        ("PriorityClass", w.DWORD),
        ("SchedulingClass", w.DWORD),
    ]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("Basic", BasicLimits),
        ("IoInfo", c.c_ulonglong * 6),
        ("ProcessMemoryLimit", c.c_size_t),
        ("JobMemoryLimit", c.c_size_t),
        ("PeakProcessMemoryUsed", c.c_size_t),
        ("PeakJobMemoryUsed", c.c_size_t),
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workload", choices=["vectors", "fts"])
    args = parser.parse_args()
    if sys.platform != "win32" or c.sizeof(c.c_void_p) != 8:
        parser.error("Use a separate 64-bit Python process on Windows x64")
    if os.environ.get("MEMROVA_SNAPSHOT") == "1":
        parser.error("Run the backup workload separately")
    scratch = tempfile.gettempdir()
    if shutil.disk_usage(scratch).free < 5 * 1024**3:
        parser.error("Point TEMP at a test volume with at least 5 GiB free")
    node = shutil.which("node.exe")
    if not node or not Path("dist/apps/cli/index.js").is_file():
        parser.error("Build Memrova first and use the repository root")

    kernel = c.WinDLL("kernel32", use_last_error=True)

    def call(name, *params, result=w.BOOL):
        fn = getattr(kernel, name)
        fn.restype = result
        value = fn(*params)
        if not value:
            raise c.WinError(c.get_last_error())
        return value

    # Only this disposable Python process and its own children join the job.
    process = w.HANDLE(kernel.GetCurrentProcess())
    mask, system = c.c_size_t(), c.c_size_t()
    call("GetProcessAffinityMask", process, c.byref(mask), c.byref(system))
    bit = mask.value & -mask.value
    job = w.HANDLE(call("CreateJobObjectW", None, None, result=w.HANDLE))
    try:
        job_extended_info = 9
        affinity, job_memory = 0x10, 0x200
        limits = ExtendedLimits()
        limits.Basic.LimitFlags = affinity | job_memory
        limits.Basic.Affinity = bit
        limits.JobMemoryLimit = 512 * 1024**2
        call("SetInformationJobObject", job, job_extended_info, c.byref(limits), c.sizeof(limits))
        call("AssignProcessToJobObject", job, process)
        actual = ExtendedLimits()

        def sample():
            call("QueryInformationJobObject", job, job_extended_info, c.byref(actual), c.sizeof(actual), None)
            call("GetProcessAffinityMask", process, c.byref(mask), c.byref(system))
            if (mask.value != bit or actual.Basic.Affinity != bit
                    or actual.Basic.LimitFlags & limits.Basic.LimitFlags != limits.Basic.LimitFlags
                    or actual.JobMemoryLimit != limits.JobMemoryLimit):
                raise RuntimeError("The requested resource limits are not active")

        sample()
        script = "tests/vector-scale.mjs" if args.workload == "vectors" else "tests/scale.mjs"
        print(json.dumps({"workload": args.workload, "logical_cpus": 1,
                          "commit_limit": actual.JobMemoryLimit}), flush=True)
        run = subprocess.run([node, script], env={**os.environ, "MEMROVA_MIXED": "1",
                                                 "TEMP": scratch, "TMP": scratch})
        sample()
        print(json.dumps({"peak_job_commit": actual.PeakJobMemoryUsed, "exit": run.returncode}))
        return run.returncode
    finally:
        call("CloseHandle", job)


if __name__ == "__main__":
    sys.exit(main())
