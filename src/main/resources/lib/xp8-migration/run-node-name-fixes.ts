// XP7: renames nodes with names XP 8 rejects, before the dump to XP 8. Remove after the XP 8 upgrade.
import * as auditlogLib from '/lib/xp/auditlog';
import type { UserKey } from '/lib/xp/auditlog';
import { getRepoConnection } from '../repos/repo-utils';
import { batchedNodeQuery } from '../utils/batched-query';
import { getParentPath } from '../paths/path-utils';
import { getAvailableName, getNormalizedContentName } from '../paths/content-name-normalization';
import { logger } from '../utils/logging';
import {
    areLayerCopiesPublished,
    formatSkippedPushes,
    getContentRepoIds,
    pushToMaster,
    toDisplayPath,
} from './run-save-blocker-fixes';

export const NODE_NAME_AUDITLOG_TYPE = 'no.nav.navno.xp8-node-name-fix';

const BRANCHES = ['draft', 'master'] as const;
const MAX_ERRORS_IN_SUMMARY = 5;

// XP 8 rejects combining marks in names. In prod these are only the ring in a decomposed "å",
// so removing the mark gives "a", like the rest of the nav.no URLs (decided 16. november 2026).
const COMBINING_MARKS_PATTERN = /[\u0300-\u036f]/g;
const FIRST_COMBINING_MARK = 0x0300;
const LAST_COMBINING_MARK = 0x036f;

export const removeCombiningMarks = (name: string) => name.replace(COMBINING_MARKS_PATTERN, '');

const buildNameQuery = () => {
    const nameConditions: string[] = [];
    for (let charCode = FIRST_COMBINING_MARK; charCode <= LAST_COMBINING_MARK; charCode++) {
        nameConditions.push(`_name LIKE '*${String.fromCharCode(charCode)}*'`);
    }

    return `(_path LIKE '/content/*' OR _path LIKE '/archive/*') AND (${nameConditions.join(' OR ')})`;
};

type NameNode = {
    _id: string;
    _name: string;
    _path: string;
    _versionKey: string;
};

type RepoBranchResult = {
    repoId: string;
    branch: string;
    nodesRenamed: number;
    nodesPushed: number;
    pushesSkipped: number;
};

type RunState = {
    dryRun: boolean;
    userKey?: UserKey;
    errors: string[];
    // repoId:nodeId of nodes renamed in draft and pushed, so master does not count them again
    pushedNodeIds: Record<string, boolean>;
    // Old public path to its summary line: the new name, and how many published paths below
    // it also get a new URL
    publicRenames: Record<string, string>;
    skippedPushes: string[];
};

const CONTENT_ROOT = '/content';

const countDescendants = (repo: ReturnType<typeof getRepoConnection>, path: string) =>
    repo.query({ count: 0, query: { like: { field: '_path', value: `${path}/*` } } }).total;

const formatPublicRename = (newName: string, descendants: number) =>
    descendants > 0 ? `${newName} (og ${descendants} stier under)` : newName;

// The name normalization listener renames draft content again after our move, unless the name
// is already normalized. Giving content its normalized name keeps draft and master equal.
const getValidName = (node: NameNode) => {
    const withoutMarks = removeCombiningMarks(node._name);
    return node._path.startsWith(`${CONTENT_ROOT}/`)
        ? getNormalizedContentName(withoutMarks)
        : withoutMarks;
};

const renameNode = (nodeId: string, result: RepoBranchResult, state: RunState) => {
    const { repoId, branch } = result;
    if (branch === 'master' && state.pushedNodeIds[`${repoId}:${nodeId}`]) {
        return;
    }

    const repo = getRepoConnection({ repoId, branch, asAdmin: true });

    // Fetched by id at rename time, since renaming a parent changes the path of its children
    const node = repo.get<NameNode>(nodeId);
    if (!node) {
        return;
    }

    const validName = getValidName(node);
    if (validName === node._name) {
        return;
    }

    // Publish the rename only if draft is unchanged since it was published, so we never publish
    // unpublished edits. Otherwise master is renamed separately when its branch is processed.
    const masterRepo = getRepoConnection({ repoId, branch: 'master', asAdmin: true });
    const canPush =
        branch === 'draft' && masterRepo.get<NameNode>(nodeId)?._versionKey === node._versionKey;

    // Pushing a moved node also pushes the draft version of its published descendants, even
    // with includeChildren: false (PushNodesCommand in XP 7.16.8)
    const hasPublishedChildren =
        canPush && masterRepo.findChildren({ parentKey: nodeId, count: 0 }).total > 0;

    const shouldPush = canPush && !hasPublishedChildren && areLayerCopiesPublished(repoId, nodeId);
    if (canPush && !shouldPush) {
        result.pushesSkipped++;
        state.skippedPushes.push(node._path);
    }

    const newName = getAvailableName(repo, getParentPath(node._path), validName);

    const isPublic =
        (branch === 'master' || shouldPush) && node._path.startsWith(`${CONTENT_ROOT}/`);

    // Pushed renames have no published children, so only master renames move published pages.
    // Counted before the move, while the old path still holds them.
    const publicDescendants =
        isPublic && branch === 'master' ? countDescendants(repo, node._path) : 0;

    if (!state.dryRun) {
        repo.move({ source: nodeId, target: newName });

        if (shouldPush) {
            pushToMaster(repo, nodeId);
        }

        auditlogLib.log({
            type: NODE_NAME_AUDITLOG_TYPE,
            ...(state.userKey && { user: state.userKey }),
            objects: [
                `${repoId}:${branch}:${nodeId}`,
                ...(shouldPush ? [`${repoId}:master:${nodeId}`] : []),
            ],
            data: {
                params: { repoId, branch, nodeId, path: node._path, pushedToMaster: shouldPush },
                result: { newName },
            },
        });
    }

    result.nodesRenamed++;
    if (shouldPush) {
        result.nodesPushed++;
        state.pushedNodeIds[`${repoId}:${nodeId}`] = true;
    }

    if (isPublic) {
        state.publicRenames[toDisplayPath(node._path)] = formatPublicRename(
            newName,
            publicDescendants
        );
    }

    logger.info(
        `${state.dryRun ? '[Dry run] ' : ''}Renaming ${repoId}:${branch}${shouldPush ? ' (pushing to master)' : ''}${canPush && !shouldPush ? ' (not pushing, has published children or unpublished layer copies)' : ''} ${nodeId} ${node._path} to ${newName}`
    );
};

const renameInRepoBranch = (repoId: string, branch: (typeof BRANCHES)[number], state: RunState) => {
    const repo = getRepoConnection({ repoId, branch, asAdmin: true });

    // Parents before children, so a child's path is current when it is renamed
    const nodeIds = batchedNodeQuery({
        repo,
        queryParams: { query: buildNameQuery(), sort: '_path ASC' },
    }).hits.map((hit) => hit.id);

    const result: RepoBranchResult = {
        repoId,
        branch,
        nodesRenamed: 0,
        nodesPushed: 0,
        pushesSkipped: 0,
    };

    nodeIds.forEach((nodeId) => {
        try {
            renameNode(nodeId, result, state);
        } catch (e) {
            const error = `${repoId}:${branch} ${nodeId} - ${e}`;
            logger.error(`Failed to rename node with name XP 8 rejects in ${error}`);
            state.errors.push(error);
        }
    });

    return result;
};

const formatResult = ({
    repoId,
    branch,
    nodesRenamed,
    nodesPushed,
    pushesSkipped,
}: RepoBranchResult) => {
    const pushed =
        branch === 'draft'
            ? `, ${nodesPushed} også publisert, ${pushesSkipped} ikke publisert av hensyn til undernoder eller språklag`
            : '';
    return `${repoId} (${branch}): ${nodesRenamed} noder får nytt navn${pushed}`;
};

const sumPerBranch = (results: RepoBranchResult[]) =>
    BRANCHES.map((branch) =>
        results
            .filter((result) => result.branch === branch)
            .reduce<RepoBranchResult>(
                (sum, result) => ({
                    ...sum,
                    nodesRenamed: sum.nodesRenamed + result.nodesRenamed,
                    nodesPushed: sum.nodesPushed + result.nodesPushed,
                    pushesSkipped: sum.pushesSkipped + result.pushesSkipped,
                }),
                { repoId: 'Alle repoer', branch, nodesRenamed: 0, nodesPushed: 0, pushesSkipped: 0 }
            )
    );

const formatPublicRenames = (publicRenames: Record<string, string>) => {
    const paths = Object.keys(publicRenames).sort((a, b) => a.localeCompare(b));
    if (paths.length === 0) {
        return [];
    }

    return [
        `Publiserte stier som endres, i ett eller flere språklag (${paths.length}):`,
        ...paths.map((path) => `${path} → ${publicRenames[path]}`),
    ];
};

export const fixXp8NodeNames = ({ dryRun, userKey }: { dryRun: boolean; userKey?: UserKey }) => {
    const state: RunState = {
        dryRun,
        userKey,
        errors: [],
        pushedNodeIds: {},
        publicRenames: {},
        skippedPushes: [],
    };

    // Root repo first: inherited layer content gets the new name through layer sync
    const results = getContentRepoIds().reduce<RepoBranchResult[]>(
        (acc, repoId) =>
            acc.concat(BRANCHES.map((branch) => renameInRepoBranch(repoId, branch, state))),
        []
    );

    results.forEach((result) => logger.info(`XP 8 node names: ${formatResult(result)}`));

    const summary = [
        'Nodenavn XP 8 ikke godtar (å → a):',
        ...(dryRun ? [] : [`Hver endring står i auditloggen (${NODE_NAME_AUDITLOG_TYPE}).`]),
        ...sumPerBranch(results).map(formatResult),
        ...formatPublicRenames(state.publicRenames),
        ...formatSkippedPushes(state.skippedPushes),
        `Feil: ${state.errors.length}`,
        ...state.errors.slice(0, MAX_ERRORS_IN_SUMMARY),
    ].join('\n');

    if (state.errors.length > 0) {
        throw new Error(summary);
    }

    return summary;
};
