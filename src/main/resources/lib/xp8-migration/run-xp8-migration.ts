// XP7: the one-time run before the dump to XP 8. Remove after the XP 8 upgrade.
import type { UserKey } from '/lib/xp/auditlog';
import { logger } from '../utils/logging';
import { fixXp8NodeNames } from './run-node-name-fixes';
import { fixXp8SaveBlockers } from './run-save-blocker-fixes';

// While the save blocker fixes run, publishing does not update search or create scheduled
// publish jobs, for anyone. Renames done directly in master never update search.
const FOLLOW_UP_TEXT =
    'Kjør nå «Oppdater alle dokumenter for eksternt søk» og «Oppretter scheduler-jobs for prepublish/unpublish». Søk og planlagt publisering oppdateres ikke for det som publiseres mens jobben kjører. Hele resultatet står i loggen («XP 8 migration summary»).';

const DRY_RUN_TEXT = 'Prøvekjøring, ingenting er endret.';

// Node names first, while cache invalidation and search updates still run: the renames change
// public URLs. The save blocker fixes pause both.
export const runXp8Migration = ({ dryRun, userKey }: { dryRun: boolean; userKey?: UserKey }) => {
    // First, since the webapp cuts long summaries
    const sections = [dryRun ? DRY_RUN_TEXT : FOLLOW_UP_TEXT];

    try {
        sections.push(fixXp8NodeNames({ dryRun, userKey }));
        sections.push(fixXp8SaveBlockers({ dryRun, userKey }));
    } catch (e) {
        sections.push(e instanceof Error ? e.message : String(e));
        const summary = sections.join('\n\n');
        logger.error(`XP 8 migration failed:\n${summary}`);
        throw new Error(summary, { cause: e });
    }

    const summary = sections.join('\n\n');
    logger.info(`XP 8 migration summary:\n${summary}`);
    return summary;
};
