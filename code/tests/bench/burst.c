// Test-only PTY producer. Same text as render.js. Small writes stay below
// the 512-byte batching threshold, including four-digit line numbers.
// Keep the producer alive between rounds to avoid measuring fork/exec.
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static int emit(int lines) {
    for (int first = 0; first < 3000; first += lines) {
        char data[4096];
        size_t size = 0;
        for (int i = first; i < first + lines; ++i) {
            int n = snprintf(data + size, sizeof data - size, "日志🌱 %d\r\n", i);
            if (n < 0 || (size_t)n >= sizeof data - size) return 1;
            size += (size_t)n;
        }
        for (size_t pos = 0; pos < size;) {
            ssize_t n = write(STDOUT_FILENO, data + pos, size - pos);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) return 2;
            pos += (size_t)n;
        }
        if (first + lines < 3000) {
            struct timespec delay = {0, 2000000};
            while (nanosleep(&delay, &delay) < 0) if (errno != EINTR) return 3;
        }
    }
    return 0;
}

int main(int argc, char **argv) {
    const int lines = argc == 2 && !strcmp(argv[1], "--small") ? 30 : 150;
    char marker[64];
    if (write(STDOUT_FILENO, "setup-777\r\n", 11) != 11) return 1;
    while (fgets(marker, sizeof marker, stdin)) {
        marker[strcspn(marker, "\r\n")] = 0;
        // A follow-up input beginning with ! only echoes its unique token.
        if (marker[0] != '!' && emit(lines)) return 1;
        if (printf("%s\r\n", marker) < 0 || fflush(stdout)) return 1;
    }
    return ferror(stdin) ? 1 : 0;
}
