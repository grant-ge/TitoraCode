// macOS test binary only. No private APIs in the desktop app. WebKit XPC
// processes are children of launchd. Give our fixture its own responsibility
// group so it cannot be confused with another app launched by the same shell.
#include <libproc.h>
#include <mach/mach_time.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *, int);
extern pid_t responsibility_get_pid_responsible_for_pid(pid_t);
extern char **environ;

static int launch(char **args) {
    posix_spawnattr_t attr;
    pid_t pid;
    if (posix_spawnattr_init(&attr) || responsibility_spawnattrs_setdisclaim(&attr, 1) ||
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC)) return 2;
    return posix_spawn(&pid, args[0], NULL, &attr, args, environ);
}

static pid_t members[512];
static size_t count;

static void add(pid_t pid) {
    if (pid <= 1) return;
    for (size_t i = 0; i < count; ++i) if (members[i] == pid) return;
    if (count >= sizeof members / sizeof *members) exit(3);
    members[count++] = pid;
}

static const char *role(pid_t pid) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (proc_pidpath(pid, path, sizeof path) <= 0) return "child";
    const char *name = strrchr(path, '/');
    if (!name) return "child";
    // Playwright's macOS WebKit builds use the Development suffix.
    if (!strcmp(name, "/com.apple.WebKit.WebContent") || !strcmp(name, "/com.apple.WebKit.WebContent.Development")) return "web";
    if (!strcmp(name, "/com.apple.WebKit.GPU") || !strcmp(name, "/com.apple.WebKit.GPU.Development")) return "gpu";
    if (!strcmp(name, "/com.apple.WebKit.Networking") || !strcmp(name, "/com.apple.WebKit.Networking.Development")) return "net";
    if (!strcmp(name, "/burst")) return "burst";
    // /bin/sh execs the configured system shell on macOS.
    if (!strcmp(path, "/bin/sh") || !strcmp(path, "/bin/bash") ||
        !strcmp(path, "/bin/zsh") || !strcmp(path, "/bin/dash")) return "shell";
    return "child";
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    if (!strcmp(argv[1], "launch")) return launch(argv + 2);
    const pid_t host = atoi(argv[2]);
    if (host <= 1 || getuid() == 0) return 2;
    const int soak = !strcmp(argv[1], "soak");
    add(host);
    pid_t pids[16384];
    if (soak || !strcmp(argv[1], "tauri")) {
        if (responsibility_get_pid_responsible_for_pid(host) != host) return 4;
        int n = proc_listpids(PROC_ALL_PIDS, 0, pids, sizeof pids);
        if (n <= 0 || n >= (int)sizeof pids) return 3;
        for (int i = 0; i < n / (int)sizeof(pid_t); ++i) {
            if (pids[i] > 1 && responsibility_get_pid_responsible_for_pid(pids[i]) == host)
                add(pids[i]);
        }
    } else return 2;
    for (size_t i = 0; i < count; ++i) {
        int n = proc_listpids(PROC_PPID_ONLY, members[i], pids, sizeof pids);
        if (n < 0 || n >= (int)sizeof pids) return 3;
        for (int j = 0; j < n / (int)sizeof(pid_t); ++j) add(pids[j]);
    }

    mach_timebase_info_data_t clock;
    if (mach_timebase_info(&clock) != KERN_SUCCESS) return 3;
    for (size_t i = 0; i < count; ++i) {
        pid_t pid = members[i];
        struct rusage_info_v4 stats;
        if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&stats)) return 5;
        double ticks = (double)stats.ri_user_time + stats.ri_system_time;
        // Sample the process tree and descriptor counts in one invocation.
        // Starting lsof and ps per child could outlive a short-lived core.
        const char *kind = i ? role(pid) : "host";
        unsigned parent = 0, descriptors = 0;
        if (soak && (!i || !strcmp(kind, "child") || !strcmp(kind, "shell") || !strcmp(kind, "burst"))) {
            struct proc_bsdinfo info;
            if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof info) != sizeof info) return 6;
            parent = info.pbi_ppid;
            struct proc_fdinfo fds[4096];
            int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, sizeof fds);
            if (bytes <= 0 || (size_t)bytes >= sizeof fds || bytes % sizeof *fds) return 7;
            descriptors = bytes / sizeof *fds;
        }
        // Emit only numeric samples and roles. Don't capture paths or arguments.
        printf("%d %s %llu %llu %llu %.3f %llu %u %u\n", pid, kind,
            stats.ri_proc_start_abstime, stats.ri_phys_footprint / 1024, stats.ri_resident_size / 1024,
            ticks * clock.numer / clock.denom / 1e6, stats.ri_interrupt_wkups, parent, descriptors);
    }
}
