// Signed, in-process checks for XPC peer identity and FD ownership. Replace
// only bootstrap discovery. No system registration or privileged execution.
#import <Foundation/Foundation.h>
#import <xpc/xpc.h>
#import <poll.h>

static xpc_connection_t localListener;
static xpc_connection_t localConnection(const char *name, dispatch_queue_t queue, uint64_t flags) {
    if (flags == XPC_CONNECTION_MACH_SERVICE_LISTENER) {
        localListener = xpc_connection_create(NULL, queue);
        return localListener;
    }
    return xpc_connection_create_from_endpoint(xpc_endpoint_create(localListener));
}
#define xpc_connection_create_mach_service localConnection
#define TT_ANONYMOUS_TEST
#define TT_DAEMON
#include "../../helper/tunnel/src/bridge.m"
#undef TT_DAEMON
#include "../../helper/tunnel/src/bridge.m"

static bool acceptFd(int fd, uid_t uid) {
    static bool used;
    bool ok = !used && uid == getuid() && write(fd, "+", 1) == 1;
    used = true;
    close(fd);
    return ok;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (!tt_listen(acceptFd, "test")) return 1;
        int fd = tt_connect("test");
        if (argc == 2 && !strcmp(argv[1], "reject")) return fd == -1 ? 0 : 2;
        if (fd < 0) return 3;
        struct pollfd incoming = {fd, POLLIN, 0};
        char b;
        if (poll(&incoming, 1, 1000) != 1 || read(fd, &b, 1) != 1 || b != '+') return 4;
        close(fd);
        if (tt_connect("test") != -2 || tt_connect("old") != -3) return 5;
        puts("PASS signed XPC, descriptor, contention and version mismatch");
        return 0;
    }
}
