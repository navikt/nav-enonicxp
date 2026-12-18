// XP7: runs the fixes in save-blocker-fixes.ts on every content node. Remove after the XP 8 upgrade.
import * as auditlogLib from '/lib/xp/auditlog';
import type { UserKey } from '/lib/xp/auditlog';
import * as taskLib from '/lib/xp/task';
import * as valueLib from '/lib/xp/value';
import { RepoConnection } from '/lib/xp/node';
import type { Content } from '/lib/xp/content';
import { getRepoConnection } from '../repos/repo-utils';
import { getLayersData } from '../localization/layers-data';
import { isContentLocalized } from '../localization/locale-utils';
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
const MAX_SKIPPED_PUSHES_IN_SUMMARY = 20;
const SITE_ROOT = '/content/www.nav.no';
const MAX_PAUSE_MS = 6 * 60 * 60 * 1000;

const categoryTexts: Record<FixCategory, string> = {
    mixin: 'mixins',
    reference: 'referanser',
    removedField: 'utfasede felt',
};

type RepoBranchResult = {
    repoId: string;
    branch: (typeof BRANCHES)[number];
    nodesChecked: number;
    nodesChanged: number;
    nodesPushed: number;
    pushesSkipped: number;
    changesPerCategory: Record<FixCategory, number>;
};

type RunState = {
    dryRun: boolean;
    userKey?: UserKey;
    errors: string[];
    pushedNodeIds: Record<string, true>;
    skippedPushes: string[];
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

// A push in the root repo makes publish-events.ts push the non-localized layer copies too,
// without checking whether they were published. Only push if every such copy is published as is.
export const areLayerCopiesPublished = (repoId: string, nodeId: string) => {
    if (repoId !== CONTENT_ROOT_REPO_ID) {
        return true;
    }

    return getContentRepoIds().every((layerRepoId) => {
        if (layerRepoId === CONTENT_ROOT_REPO_ID) {
            return true;
        }

        const layerDraft = getRepoConnection({
            repoId: layerRepoId,
            branch: 'draft',
            asAdmin: true,
        }).get<Content & { _versionKey: string }>(nodeId);
        if (!layerDraft || isContentLocalized(layerDraft)) {
            return true;
        }

        const layerMaster = getRepoConnection({
            repoId: layerRepoId,
            branch: 'master',
            asAdmin: true,
        }).get<{ _versionKey: string }>(nodeId);

        return layerMaster?._versionKey === layerDraft._versionKey;
    });
};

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

const isPublishedAsIs = (repoId: string, nodeId: string) => {
    // Read right before writing, since the batch may have been read a while ago
    const draftNode = getRepoConnection({ repoId, branch: 'draft', asAdmin: true }).get<{
        _versionKey: string;
    }>(nodeId);
    const masterNode = getRepoConnection({ repoId, branch: 'master', asAdmin: true }).get<{
        _versionKey: string;
    }>(nodeId);

    return !!draftNode && draftNode._versionKey === masterNode?._versionKey;
};

const fixNode = (
    repo: RepoConnection,
    node: Record<string, any>,
    result: RepoBranchResult,
    state: RunState
) => {
    const nodeId: string = node._id;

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

    // Publish the fix only if draft is unchanged since it was published, so we never
    // publish unpublished edits. Keeps Content Studio from showing the content as modified.
    const canPush = result.branch === 'draft' && isPublishedAsIs(result.repoId, nodeId);
    const shouldPush = canPush && areLayerCopiesPublished(result.repoId, nodeId);
    if (canPush && !shouldPush) {
        result.pushesSkipped++;
        state.skippedPushes.push(node._path);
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
        `${state.dryRun ? '[Dry run] ' : ''}Fixing ${changes.length} XP 8 save blockers in ${result.repoId}:${result.branch}${shouldPush ? ' (pushing to master)' : ''}${canPush && !shouldPush ? ' (not pushing, layer copies are not published as is)' : ''} ${nodeId} ${node._path}: ${changes
            .map((change) => change.field)
            .join(', ')}`
    );
};

const fixRepoBranch = (repoId: string, branch: (typeof BRANCHES)[number], state: RunState) => {
    const repo = getRepoConnection({ repoId, branch, asAdmin: true });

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
        pushesSkipped: 0,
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
                fixNode(repo, node, result, state);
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
    pushesSkipped,
    changesPerCategory,
}: RepoBranchResult) => {
    const categories = (Object.keys(changesPerCategory) as FixCategory[])
        .filter((category) => changesPerCategory[category] > 0)
        .map((category) => `${categoryTexts[category]} ${changesPerCategory[category]}`)
        .join(', ');

    const pushed =
        branch === 'draft'
            ? `, ${nodesPushed} også publisert, ${pushesSkipped} ikke publisert av hensyn til språklag`
            : '';

    return `${repoId} (${branch}): ${nodesChanged} av ${nodesChecked} noder${pushed}${categories ? ` (${categories})` : ''}`;
};

// Shared with run-node-name-fixes.ts. Keeps the summary short.
export const toDisplayPath = (path: string) =>
    path.startsWith(`${SITE_ROOT}/`) ? path.substring(SITE_ROOT.length) : path;

// Shared with run-node-name-fixes.ts. Master was fixed on its own, so Content Studio shows these
// as modified until someone publishes them. Layer copies usually share the path, so each path
// is listed once.
export const formatSkippedPushes = (skippedPushes: string[]) => {
    if (skippedPushes.length === 0) {
        return [];
    }

    const countPerPath = skippedPushes.reduce<Record<string, number>>((acc, path) => {
        acc[path] = (acc[path] ?? 0) + 1;
        return acc;
    }, {});
    const paths = Object.keys(countPerPath).sort((a, b) => a.localeCompare(b));

    return [
        `Ikke publisert, vises som endret i Content Studio (${skippedPushes.length} noder i ${paths.length} stier, se loggen for repo):`,
        ...paths
            .slice(0, MAX_SKIPPED_PUSHES_IN_SUMMARY)
            .map(
                (path) =>
                    `${toDisplayPath(path)}${countPerPath[path] > 1 ? ` (${countPerPath[path]} repoer)` : ''}`
            ),
        ...(paths.length > MAX_SKIPPED_PUSHES_IN_SUMMARY
            ? [`… og ${paths.length - MAX_SKIPPED_PUSHES_IN_SUMMARY} til, se loggen`]
            : []),
    ];
};

const sumPerBranch = (results: RepoBranchResult[]) =>
    BRANCHES.map((branch) =>
        results
            .filter((result) => result.branch === branch)
            .reduce<RepoBranchResult>(
                (sum, result) => ({
                    ...sum,
                    nodesChecked: sum.nodesChecked + result.nodesChecked,
                    nodesChanged: sum.nodesChanged + result.nodesChanged,
                    nodesPushed: sum.nodesPushed + result.nodesPushed,
                    pushesSkipped: sum.pushesSkipped + result.pushesSkipped,
                    changesPerCategory: {
                        mixin: sum.changesPerCategory.mixin + result.changesPerCategory.mixin,
                        reference:
                            sum.changesPerCategory.reference + result.changesPerCategory.reference,
                        removedField:
                            sum.changesPerCategory.removedField +
                            result.changesPerCategory.removedField,
                    },
                }),
                {
                    repoId: 'Alle repoer',
                    branch,
                    nodesChecked: 0,
                    nodesChanged: 0,
                    nodesPushed: 0,
                    pushesSkipped: 0,
                    changesPerCategory: { mixin: 0, reference: 0, removedField: 0 },
                }
            )
    );

export const fixXp8SaveBlockers = ({ dryRun, userKey }: { dryRun: boolean; userKey?: UserKey }) => {
    const state: RunState = {
        dryRun,
        userKey,
        errors: [],
        pushedNodeIds: {},
        skippedPushes: [],
    };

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
        // end instead of invalidating per node, and skip the search document updates on push.
        toggleCacheInvalidationOnNodeEvents({ shouldDefer: true, maxDeferTime: MAX_PAUSE_MS });
        pauseExternalSearchUpdates(MAX_PAUSE_MS);

        try {
            results = fixAllRepos();
        } finally {
            resumeExternalSearchUpdates();
            toggleCacheInvalidationOnNodeEvents({ shouldDefer: false });
        }
    }

    results.forEach((result) => logger.info(`XP 8 save blockers: ${formatResult(result)}`));

    const summary = [
        'Innhold XP 8 ikke kan lagre:',
        ...(dryRun ? [] : [`Hver endring står i auditloggen (${SAVE_BLOCKER_AUDITLOG_TYPE}).`]),
        ...sumPerBranch(results).map(formatResult),
        ...formatSkippedPushes(state.skippedPushes),
        `Feil: ${state.errors.length}`,
        ...state.errors.slice(0, MAX_ERRORS_IN_SUMMARY),
    ].join('\n');

    if (state.errors.length > 0) {
        throw new Error(summary);
    }

    return summary;
};
