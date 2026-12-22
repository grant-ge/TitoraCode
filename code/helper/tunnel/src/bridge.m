// launchd owns the Mach name. Only a mutually authenticated XPC exchange
// creates a private socket pair. Data and secrets never go in XPC dictionaries.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <ServiceManagement/ServiceManagement.h>
#import <xpc/xpc.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>

#ifdef TT_ANONYMOUS_TEST
#define TT_APP_ID "com.titora.code.xpctest"
#define TT_BUNDLE NSBundle.mainBundle.bundlePath
#elif defined(TT_SM_PROBE)
#define TT_APP_ID "com.titora.code.smcheck"
#define TT_BUNDLE @"/Applications/Titora Network Check.app"
#else
#define TT_APP_ID "com.titora.code"
#define TT_BUNDLE @"/Applications/TitoraCode.app"
#endif
#ifdef TT_ANONYMOUS_TEST
#define TT_LABEL TT_APP_ID
#else
#define TT_LABEL TT_APP_ID ".network"
#endif
#define TT_REQUIRE(id) "anchor apple generic and certificate leaf[subject.OU] = \"3X5DVPNRS7\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"" id "\""

#ifdef TT_DAEMON
static bool validPeer(xpc_object_t message, NSString *path) {
    SecCodeRef code = NULL;
    CFURLRef url = NULL;
    if (SecCodeCreateWithXPCMessage(message, kSecCSDefaultFlags, &code) != errSecSuccess) return false;
    OSStatus rc = SecCodeCopyPath(code, kSecCSDefaultFlags, &url);
    CFRelease(code);
    if (rc != errSecSuccess || !url) return false;
    return [((__bridge_transfer NSURL *)url).path isEqualToString:path];
}

typedef bool (*Accept)(int, uid_t);
static xpc_connection_t listener;
bool tt_listen(Accept acceptSocket, const char *build) {
    dispatch_queue_t queue = dispatch_queue_create(TT_LABEL, DISPATCH_QUEUE_SERIAL);
    listener = xpc_connection_create_mach_service(TT_LABEL, queue, XPC_CONNECTION_MACH_SERVICE_LISTENER);
    if (!listener) return false;
    NSString *version = [NSString stringWithUTF8String:build];
    xpc_connection_set_event_handler(listener, ^(xpc_object_t peer) {
        if (xpc_get_type(peer) != XPC_TYPE_CONNECTION) return;
        xpc_connection_set_target_queue(peer, queue);
        if (xpc_connection_set_peer_code_signing_requirement(peer, TT_REQUIRE(TT_APP_ID)) != 0) {
            xpc_connection_cancel(peer);
            return;
        }
        xpc_connection_set_event_handler(peer, ^(xpc_object_t request) {
            @autoreleasepool {
                if (xpc_get_type(request) != XPC_TYPE_DICTIONARY) return;
                xpc_connection_t sender = xpc_dictionary_get_remote_connection(request);
                xpc_object_t reply = xpc_dictionary_create_reply(request);
                if (!sender || !reply) return;
                struct stat st;
                uid_t uid = xpc_connection_get_euid(sender);
                if (uid == 0 || stat("/dev/console", &st) || uid != st.st_uid ||
                    !validPeer(request, TT_BUNDLE)) return;
                const char *expected = xpc_dictionary_get_string(request, "build");
                if (!expected || strcmp(expected, version.UTF8String) != 0) {
                    xpc_dictionary_set_int64(reply, "error", -3);
                } else {
                    int pair[2];
                    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) return;
                    if (fcntl(pair[0], F_SETFD, FD_CLOEXEC) || fcntl(pair[1], F_SETFD, FD_CLOEXEC)) {
                        close(pair[0]); close(pair[1]); return;
                    }
                    // Calling the receiver transfers ownership even on rejection.
                    if (acceptSocket(pair[0], uid)) xpc_dictionary_set_fd(reply, "lease", pair[1]);
                    else xpc_dictionary_set_int64(reply, "error", -2);
                    close(pair[1]);
                }
                xpc_connection_send_message(sender, reply);
            }
        });
        xpc_connection_activate(peer);
    });
    xpc_connection_activate(listener);
    return true;
}
#else
// Called on a blocking worker. A late reply owns no live descriptor.
int tt_connect(const char *build) {
    @autoreleasepool {
        if (@available(macOS 13, *)) {
            xpc_connection_t connection = xpc_connection_create_mach_service(
                TT_LABEL, NULL, XPC_CONNECTION_MACH_SERVICE_PRIVILEGED);
            if (!connection) return -1;
            if (xpc_connection_set_peer_code_signing_requirement(connection, TT_REQUIRE(TT_LABEL)) != 0) {
                xpc_connection_cancel(connection);
                return -1;
            }
            xpc_connection_set_event_handler(connection, ^(xpc_object_t event) { (void)event; });
            xpc_connection_activate(connection);
            dispatch_semaphore_t ready = dispatch_semaphore_create(0);
            __block xpc_object_t response = nil;
            xpc_object_t request = xpc_dictionary_create_empty();
            xpc_dictionary_set_string(request, "build", build);
            xpc_connection_send_message_with_reply(connection, request,
                dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^(xpc_object_t reply) {
                    response = reply;
                    dispatch_semaphore_signal(ready);
                });
            long expired = dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC));
            xpc_connection_cancel(connection);
            if (expired || !response || xpc_get_type(response) != XPC_TYPE_DICTIONARY) return -1;
            int64_t error = xpc_dictionary_get_int64(response, "error");
            if (error == -2 || error == -3) return (int)error;
            int fd = xpc_dictionary_dup_fd(response, "lease");
            if (fd >= 0 && fcntl(fd, F_SETFD, FD_CLOEXEC)) { close(fd); return -1; }
            return fd;
        }
        return -1;
    }
}

// 0 not registered, 1 enabled, 2 awaiting approval, 3 missing, negatives are errors.
int tt_network_service(int operation) {
    @autoreleasepool {
        if (@available(macOS 13, *)) {
            if (![NSBundle.mainBundle.bundlePath isEqualToString:TT_BUNDLE]) return -2;
            SMAppService *service = [SMAppService daemonServiceWithPlistName:@TT_LABEL ".plist"];
            NSError *error = nil;
            // macOS 26 also returns NotFound before the first BTM record exists.
            if (operation == 1 && service.status != SMAppServiceStatusEnabled &&
                service.status != SMAppServiceStatusRequiresApproval)
                [service registerAndReturnError:&error];
            if (operation == 2 && service.status != SMAppServiceStatusNotRegistered) {
                // The synchronous variant can return before launchd has reaped
                // the job. Wait on the worker, never on the app's main queue.
                dispatch_semaphore_t done = dispatch_semaphore_create(0);
                __block NSError *failure = nil;
                [service unregisterWithCompletionHandler:^(NSError *result) {
                    failure = result;
                    dispatch_semaphore_signal(done);
                }];
                if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC))) return -3;
                if (failure.code != kSMErrorJobNotFound) error = failure;
            }
            SMAppServiceStatus status = service.status;
#ifdef TT_SM_PROBE
            if (error) NSLog(@"%@ %ld %@", error.domain, (long)error.code, error.localizedDescription);
#endif
            if (operation == 1 && error && status != SMAppServiceStatusRequiresApproval &&
                status != SMAppServiceStatusEnabled)
                return error.code == kSMErrorAlreadyRegistered ? -4 : -3;
            if (operation == 2 && error) return -3;
            switch (status) {
                case SMAppServiceStatusNotRegistered: return 0;
                case SMAppServiceStatusEnabled: return 1;
                case SMAppServiceStatusRequiresApproval: return 2;
                default: return 3;
            }
        }
        return -1;
    }
}
#endif
