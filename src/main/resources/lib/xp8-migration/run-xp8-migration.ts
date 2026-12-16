// XP7: the one-time run before the dump to XP 8. Remove after the XP 8 upgrade.
import type { UserKey } from '/lib/xp/auditlog';
import { fixXp8NodeNames } from './run-node-name-fixes';
import { fixXp8SaveBlockers } from './run-save-blocker-fixes';

// Node names first, while cache invalidation and search updates still run: the renames change
// public URLs. The save blocker fixes pause both.
export const runXp8Migration = ({ dryRun, userKey }: { dryRun: boolean; userKey?: UserKey }) => {
    const nodeNameSummary = fixXp8NodeNames({ dryRun, userKey });

    try {
        return `${nodeNameSummary}\n\n${fixXp8SaveBlockers({ dryRun, userKey })}`;
    } catch (e) {
        throw new Error(`${nodeNameSummary}\n\n${e instanceof Error ? e.message : e}`, {
            cause: e,
        });
    }
};
