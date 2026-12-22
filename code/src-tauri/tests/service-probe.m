// Deliberately inert. No engine, routes, proxy settings or DNS.
#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>
#import <sys/socket.h>
#import <poll.h>
#import <unistd.h>

extern int tt_network_service(int);
extern int tt_connect(const char *);
int main(int argc, char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        int op = !strcmp(argv[1], "register") ? 1 : !strcmp(argv[1], "unregister") ? 2 : 0;
        int status = tt_network_service(op);
        printf("SM status=%d\n", status);
        if (!strcmp(argv[1],"settings")) [SMAppService openSystemSettingsLoginItems];
        if (!strcmp(argv[1], "ping")) {
            if (status != 1) return 3;
            int fd = tt_connect("probe");
            if (fd < 0) { fprintf(stderr,"rendezvous error %d\n",fd); return 4; }
            struct pollfd incoming = {fd, POLLIN, 0};
            unsigned char byte = 0;
            if (poll(&incoming, 1, 1000) == 1) read(fd, &byte, 1);
            close(fd);
            if (byte != 42) return 5;
            if (tt_connect("stale") != -3) return 6;
            puts("PASS signed on-demand root handshake and version rejection");
        }
        return status < 0 || status == 3;
    }
}
