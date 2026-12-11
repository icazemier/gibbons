/**
 * Bounded retry for `npm run release`.
 *
 * `changeset publish` is idempotent: it asks the registry which versions it
 * already serves and publishes only what is missing, so a retry can never
 * double-publish. What it cannot survive is a transient registry failure: on
 * 2026-12-11 npm's transparency log answered 500 for about seventeen seconds,
 * and the release failed on the spot — leaving the version landed on the
 * branch through the version pull request but absent from npm, with the JSR
 * job and every verification skipped downstream. This wrapper absorbs that
 * class of failure inside the same run: three attempts, backoff with jitter,
 * then a genuine failure.
 *
 * Jitter exists because the sibling repositories release in the same window:
 * simultaneous retries must not stampede the very registry that is
 * struggling.
 */
import { spawnSync } from "node:child_process";
import { log, error } from "node:console";
import { setTimeout as sleep } from "node:timers/promises";
import process from "node:process";

const ATTEMPTS = 3;
// Wait before the 2nd and 3rd attempt, with jitter on top.
const BACKOFF_MS = [30_000, 120_000];
const JITTER_MS = [15_000, 30_000];

const waitWithJitter = async (index) => {
    const ms = BACKOFF_MS[index] + Math.floor(Math.random() * JITTER_MS[index]);
    log(
        `publish-retry: waiting ${Math.round(ms / 1000)}s before attempt ${
            index + 2
        }`
    );
    await sleep(ms);
};

for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    log(`publish-retry: npm run release — attempt ${attempt}/${ATTEMPTS}`);
    const result = spawnSync("npm", ["run", "release"], { stdio: "inherit" });

    if (result.status === 0) {
        log(`publish-retry: publish succeeded on attempt ${attempt}`);
        process.exit(0);
    }

    if (attempt === ATTEMPTS) {
        error(
            `publish-retry: publish failed ${ATTEMPTS} attempts — reporting failure`
        );
        process.exit(result.status ?? 1);
    }

    await waitWithJitter(attempt - 1);
}
