/**
 * Bounded retry for `npm run publish:jsr`, with the JSR half-success trap
 * handled explicitly.
 *
 * `jsr publish` can fail AFTER the registry has already created the version
 * server-side (2026-12-11: the monorepo's version was created at 10:15:13 and
 * the CLI errored at 10:15:16 on a transparency-log 500), so a blind retry
 * would publish over an existing version. After every failed attempt the
 * registries are checked first — a version that is already served counts as
 * success, whatever the CLI said. The last attempt gets the full propagation
 * window as its arbiter: evidence beats exit codes.
 */
import { spawnSync } from "node:child_process";
import { log, error } from "node:console";
import { setTimeout as sleep } from "node:timers/promises";
import process from "node:process";

const ATTEMPTS = 3;
// Wait before the 2nd and 3rd attempt, with jitter on top: the sibling
// repositories release in the same window, so simultaneous retries must not
// stampede the very registry that is struggling.
const BACKOFF_MS = [30_000, 120_000];
const JITTER_MS = [15_000, 30_000];

// Between attempts the answer must be fast, not exhaustive: the full
// propagation window belongs to the always-run verify job. Two quick polls
// settle "already served" versus "not coming".
const FAST_RETRIES = 2;
const FAST_RETRY_DELAY_MS = 15_000;

const npmRun = (script, extraEnv = {}) => {
    const result = spawnSync("npm", ["run", script], {
        stdio: "inherit",
        env: { ...process.env, ...extraEnv },
    });
    return result.status;
};

const bothRegistriesServeIt = (retries, delayMs) =>
    npmRun("verify:published", {
        VERIFY_RETRIES: String(retries),
        VERIFY_RETRY_DELAY_MS: String(delayMs),
    }) === 0;

const waitWithJitter = async (index) => {
    const ms = BACKOFF_MS[index] + Math.floor(Math.random() * JITTER_MS[index]);
    log(`jsr-publish-retry: waiting ${Math.round(ms / 1000)}s`);
    await sleep(ms);
};

for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    log(`jsr-publish-retry: publish to JSR — attempt ${attempt}/${ATTEMPTS}`);
    const status = npmRun("publish:jsr");

    if (status === 0) {
        log(`jsr-publish-retry: JSR publish succeeded on attempt ${attempt}`);
        process.exit(0);
    }

    log(
        `jsr-publish-retry: attempt ${attempt} failed (exit ${status}) — checking whether the version is already served`
    );

    if (bothRegistriesServeIt(FAST_RETRIES, FAST_RETRY_DELAY_MS)) {
        log(
            "jsr-publish-retry: both registries already serve this version — the CLI failure was cosmetic, treating the publish as done"
        );
        process.exit(0);
    }

    if (attempt < ATTEMPTS) {
        await waitWithJitter(attempt - 1);
        continue;
    }

    // Final arbiter with the default full window: npm was measured 2m13s to
    // 5m30s to appear on 2026-12-04, so the last word on "did it ship?" is
    // registry evidence, not the exit code.
    if (bothRegistriesServeIt()) {
        log(
            "jsr-publish-retry: both registries serve this version after the full window — treating the publish as done"
        );
        process.exit(0);
    }

    error(
        `jsr-publish-retry: JSR publish failed ${ATTEMPTS} attempts and the version is not served by both registries — reporting failure`
    );
    process.exit(1);
}
