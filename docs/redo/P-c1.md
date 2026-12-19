# REDO for P (cycle 1) - tests failed after merge
Branch: dev-p  Sha: 4107055a9b55883a17db17feac9163b00de4efe1
Log tail:
services/overview-api test: [2m   Start at [22m 00:17:49
services/overview-api test: [2m   Duration [22m 1.97s[2m (transform 738ms, setup 0ms, collect 1.15s, tests 26ms, environment 1ms, prepare 943ms)[22m
services/route-api test: Done
services/overview-api test: Done
services/tracker-sweep test: [1m[7m[36m RUN [39m[27m[22m [36mv2.1.9 [39m[90mC:/Users/Prince/OneDrive/Desktop/winter/services/tracker-sweep[39m
services/tracker-tick test: [1m[7m[36m RUN [39m[27m[22m [36mv2.1.9 [39m[90mC:/Users/Prince/OneDrive/Desktop/winter/services/tracker-tick[39m
services/tracker-tick test:  [32m✓[39m tests/smoke.test.ts [2m([22m[2m1 test[22m[2m)[22m[90m 2[2mms[22m[39m
services/tracker-sweep test:  [32m✓[39m tests/smoke.test.ts [2m([22m[2m1 test[22m[2m)[22m[90m 2[2mms[22m[39m
services/tracker-sweep test: [2m Test Files [22m [1m[32m1 passed[39m[22m[90m (1)[39m
services/tracker-tick test: [2m Test Files [22m [1m[32m1 passed[39m[22m[90m (1)[39m
services/tracker-tick test: [2m      Tests [22m [1m[32m1 passed[39m[22m[90m (1)[39m
services/tracker-tick test: [2m   Start at [22m 00:17:52
services/tracker-tick test: [2m   Duration [22m 710ms[2m (transform 72ms, setup 0ms, collect 71ms, tests 2ms, environment 0ms, prepare 221ms)[22m
services/tracker-sweep test: [2m      Tests [22m [1m[32m1 passed[39m[22m[90m (1)[39m
services/tracker-sweep test: [2m   Start at [22m 00:17:51
services/tracker-sweep test: [2m   Duration [22m 1.02s[2m (transform 380ms, setup 0ms, collect 530ms, tests 2ms, environment 0ms, prepare 218ms)[22m
services/tracker-sweep test: Done
services/tracker-tick test: Done
apps/web test$ vitest run
tests/edge test$ vitest run
tests/integration test$ vitest run
tests/integration test: [1m[7m[36m RUN [39m[27m[22m [36mv2.1.9 [39m[90mC:/Users/Prince/OneDrive/Desktop/winter/tests/integration[39m
tests/edge test: [1m[7m[36m RUN [39m[27m[22m [36mv2.1.9 [39m[90mC:/Users/Prince/OneDrive/Desktop/winter/tests/edge[39m
apps/web test: [1m[7m[36m RUN [39m[27m[22m [36mv2.1.9 [39m[90mC:/Users/Prince/OneDrive/Desktop/winter/apps/web[39m
tests/edge test:  [31m❯[39m c1-ownership-auth.test.ts [2m([22m[2m0 test[22m[2m)[22m
tests/edge test:  [32m✓[39m edge.test.ts [2m([22m[2m1 test[22m[2m)[22m[90m 4[2mms[22m[39m
tests/edge test: [31m⎯⎯⎯⎯⎯⎯[1m[7m Failed Suites 1 [27m[22m⎯⎯⎯⎯⎯⎯⎯[39m
tests/edge test: [31m[1m[7m FAIL [27m[22m[39m c1-ownership-auth.test.ts[2m [ c1-ownership-auth.test.ts ][22m
tests/edge test: [31m[1mError[22m: Failed to load url @winterwise/shared (resolved id: @winterwise/shared) in C:/Users/Prince/OneDrive/Desktop/winter/tests/edge/c1-ownership-auth.test.ts. Does the file exist?[39m
tests/edge test: [90m [2m❯[22m loadAndTransform ../../node_modules/.pnpm/vite@5.4.21/node_modules/vite/dist/node/chunks/dep-BK3b2jBa.js:[2m51969:17[22m[39m
tests/edge test: [31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯[22m[39m
tests/edge test: [2m Test Files [22m [1m[31m1 failed[39m[22m[2m | [22m[1m[32m1 passed[39m[22m[90m (2)[39m
tests/edge test: [2m      Tests [22m [1m[32m1 passed[39m[22m[90m (1)[39m
tests/edge test: [2m   Start at [22m 00:17:53
tests/edge test: [2m   Duration [22m 1.41s[2m (transform 206ms, setup 0ms, collect 165ms, tests 4ms, environment 0ms, prepare 633ms)[22m
tests/edge test: Failed
C:\Users\Prince\OneDrive\Desktop\winter\tests\edge:
 ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @winterwise/tests-edge@1.0.0 test: `vitest run`
Exit status 1
 ELIFECYCLE  Command failed with exit code 1.

Task: reset to backup (pnpm agent:redo), redo your cycle work, run all tests, push your branch again.
