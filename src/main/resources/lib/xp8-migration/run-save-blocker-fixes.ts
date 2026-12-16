// XP7: runs the fixes in save-blocker-fixes.ts on every content node. Remove after the XP 8 upgrade.
import * as auditlogLib from '/lib/xp/auditlog';
import type { UserKey } from '/lib/xp/auditlog';
import * as taskLib from '/lib/xp/task';
import * as valueLib from '/lib/xp/value';
import { RepoConnection } from '/lib/xp/node';
import { getRepoConnection } from '../repos/repo-utils';
import { getLayersData } from '../localization/layers-data';
import { batchedNodeQuery } from '../utils/batched-query';
import { CONTENT_ROOT_REPO_ID } from '../constants';
import { logger } from '../utils/logging';
import { toggleCacheInvalidationOnNodeEvents } from '../cache/invalidate-event-defer';
import { pauseExternalSearchUpdates, resumeExternalSearchUpdates } from '../search/event-handlers';
import { FixCategory, fixSaveBlockers, getReferenceFieldValues } from './save-blocker-fixes';

export const SAVE_BLOCKER_AUDITLOG_TYPE = 'no.nav.navno.xp8-save-blocker-fix';

const BRANCHES = ['draft', 'master'] as const;
const GET_BATCH_SIZE = 500;
const MAX_ERRORS_IN_SUMMARY = 5;
const MAX_PAUSE_MS = 6 * 60 * 60 * 1000;

const categoryTexts: Record<FixCategory, string> = {
    mixin: 'mixins',
    reference: 'referanser',
    removedField: 'utfasede felt',
};

type RepoBranchResult = {
    repoId: string;
    branch: string;
    nodesChecked: number;
    nodesChanged: number;
    nodesPushed: number;
    changesPerCategory: Record<FixCategory, number>;
};

type RunState = {
    dryRun: boolean;
    userKey?: UserKey;
    errors: string[];
    pushedNodeIds: Record<string, true>;
};

// Root repo first: if inherited content in a layer is updated while the root content is
// unchanged since it was published, publish-events.ts pushes the layer content to master
export const getContentRepoIds = () => [
    CONTENT_ROOT_REPO_ID,
    ...Object.values(getLayersData().localeToRepoIdMap).filter(
        (repoId) => repoId !== CONTENT_ROOT_REPO_ID
    ),
];

const isIndexedAsReference = (repo: RepoConnection, nodeId: string, value: string) =>
    repo.query({
        count: 0,
        query: `_id = '${nodeId}'`,
        filters: { hasValue: { field: '_references', values: [value] } },
    }).total > 0;

export const pushToMaster = (repo: RepoConnection, nodeId: string) => {
    const pushResult = repo.push({
        key: nodeId,
        target: 'master',
        resolve: false,
        includeChildren: false,
    });

    if (pushResult.failed.length > 0) {
        throw new Error(`Push to master failed: ${JSON.stringify(pushResult.failed)}`);
    }
};

const fixNode = (
    repo: RepoConnection,
    node: Record<string, any>,
    masterVersionKey: string | undefined,
    result: RepoBranchResult,
    state: RunState
) => {
    const nodeId: string = node._id;

    // Publish the fix only if draft is unchanged since it was published, so we never
    // publish unpublished edits. Keeps Content Studio from showing the content as modified.
    const shouldPush = result.branch === 'draft' && masterVersionKey === node._versionKey;

    const referenceIds = getReferenceFieldValues(node).filter((value) =>
        isIndexedAsReference(repo, nodeId, value)
    );

    const changes = fixSaveBlockers(JSON.parse(JSON.stringify(node)), {
        referenceIds,
        toReference: (id) => id,
    });
    if (changes.length === 0) {
        return;
    }

    if (!state.dryRun) {
        // No lookups or context switches in the editor, see remove-unpublished.ts
        repo.modify({
            key: nodeId,
            editor: (nodeToEdit) => {
                fixSaveBlockers(nodeToEdit, { referenceIds, toReference: valueLib.reference });
                return nodeToEdit;
            },
        });

        if (shouldPush) {
            pushToMaster(repo, nodeId);
            state.pushedNodeIds[`${result.repoId}:${nodeId}`] = true;
        }

        auditlogLib.log({
            type: SAVE_BLOCKER_AUDITLOG_TYPE,
            ...(state.userKey && { user: state.userKey }),
            objects: [
                `${result.repoId}:${result.branch}:${nodeId}`,
                ...(shouldPush ? [`${result.repoId}:master:${nodeId}`] : []),
            ],
            data: {
                params: {
                    repoId: result.repoId,
                    branch: result.branch,
                    nodeId,
                    path: node._path,
                    pushedToMaster: shouldPush,
                },
                result: { changes },
            },
        });
    }

    result.nodesChanged++;
    if (shouldPush) {
        result.nodesPushed++;
    }
    changes.forEach((change) => result.changesPerCategory[change.category]++);

    logger.info(
        `${state.dryRun ? '[Dry run] ' : ''}Fixing ${changes.length} XP 8 save blockers in ${result.repoId}:${result.branch}${shouldPush ? ' (pushing to master)' : ''} ${nodeId} ${node._path}: ${changes
            .map((change) => change.field)
            .join(', ')}`
    );
};

const fixRepoBranch = (repoId: string, branch: (typeof BRANCHES)[number], state: RunState) => {
    const repo = getRepoConnection({ repoId, branch, asAdmin: true });
    const masterRepo = getRepoConnection({ repoId, branch: 'master', asAdmin: true });

    const nodeIds = batchedNodeQuery({
        repo,
        queryParams: {
            query: "_path LIKE '/content/*' OR _path LIKE '/archive/*'",
            // Layer sync writes during the run can reorder unsorted hits between batches and
            // skip nodes. _id is not sortable in XP 7, so sort on the (unique) path instead.
            sort: '_path ASC',
        },
    }).hits.map((hit) => hit.id);

    const result: RepoBranchResult = {
        repoId,
        branch,
        nodesChecked: 0,
        nodesChanged: 0,
        nodesPushed: 0,
        changesPerCategory: { mixin: 0, reference: 0, removedField: 0 },
    };

    for (let start = 0; start < nodeIds.length; start += GET_BATCH_SIZE) {
        taskLib.progress({
            info: `${repoId} (${branch})`,
            current: start,
            total: nodeIds.length,
        });

        const batchIds = nodeIds.slice(start, start + GET_BATCH_SIZE);
        const nodes = [].concat(repo.get(batchIds) as any);

        const masterVersionKeys: Record<string, string> = {};
        if (branch === 'draft') {
            [].concat(masterRepo.get(batchIds) as any).forEach((masterNode: any) => {
                if (masterNode) {
                    masterVersionKeys[masterNode._id] = masterNode._versionKey;
                }
            });
        }

        nodes.forEach((node: Record<string, any> | null) => {
            if (!node) {
                return;
            }

            result.nodesChecked++;

            // Already fixed by pushing the fixed draft
            if (state.pushedNodeIds[`${repoId}:${node._id}`]) {
                return;
            }

            try {
                fixNode(repo, node, masterVersionKeys[node._id], result, state);
            } catch (e) {
                const error = `${repoId}:${branch} ${node._id} ${node._path} - ${e}`;
                logger.error(`Failed to fix XP 8 save blockers in ${error}`);
                state.errors.push(error);
            }
        });
    }

    return result;
};

const formatResult = ({
    repoId,
    branch,
    nodesChecked,
    nodesChanged,
    nodesPushed,
    changesPerCategory,
}: RepoBranchResult) => {
    const categories = (Object.keys(changesPerCategory) as FixCategory[])
        .filter((category) => changesPerCategory[category] > 0)
        .map((category) => `${categoryTexts[category]} ${changesPerCategory[category]}`)
        .join(', ');

    const pushed = branch === 'draft' ? `, ${nodesPushed} også publisert` : '';

    return `${repoId} (${branch}): ${nodesChanged} av ${nodesChecked} noder${pushed}${categories ? ` (${categories})` : ''}`;
};

export const fixXp8SaveBlockers = ({ dryRun, userKey }: { dryRun: boolean; userKey?: UserKey }) => {
    const state: RunState = { dryRun, userKey, errors: [], pushedNodeIds: {} };

    const fixAllRepos = () =>
        getContentRepoIds().reduce<RepoBranchResult[]>(
            (acc, repoId) =>
                acc.concat(BRANCHES.map((branch) => fixRepoBranch(repoId, branch, state))),
            []
        );

    let results: RepoBranchResult[];

    if (dryRun) {
        results = fixAllRepos();
    } else {
        // The pushes change nothing that is shown or indexed. Wipe the frontend cache once at the
        // end instead of invalidating per node, and skip the search index updates.
        toggleCacheInvalidationOnNodeEvents({ shouldDefer: true, maxDeferTime: MAX_PAUSE_MS });
        pauseExternalSearchUpdates(MAX_PAUSE_MS);

        try {
            results = fixAllRepos();
        } finally {
            resumeExternalSearchUpdates();
            toggleCacheInvalidationOnNodeEvents({ shouldDefer: false });
        }
    }

    const summary = [
        dryRun
            ? 'Prøvekjøring, ingenting er endret.'
            : `Endret. Der utkastet var likt publisert versjon, er rettingen også publisert. Hver endring står i auditloggen (${SAVE_BLOCKER_AUDITLOG_TYPE}).`,
        ...results.map(formatResult),
        `Feil: ${state.errors.length}`,
        ...state.errors.slice(0, MAX_ERRORS_IN_SUMMARY),
    ].join('\n');

    if (state.errors.length > 0) {
        throw new Error(summary);
    }

    return summary;
};
