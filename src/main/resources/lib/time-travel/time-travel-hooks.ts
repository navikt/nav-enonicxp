/*
 * Monkey-patch hacks for content retrieval functions, adding the option to get content from a certain timestamp,
 * with all references also correctly resolved to this timestamp.
 *
 * */

import * as contentLib from '/lib/xp/content';
import * as nodeLib from '/lib/xp/node';
import * as contextLib from '/lib/xp/context';
import { RepoConnection } from '/lib/xp/node';
import { getContentVersionFromTime } from '../utils/version-utils';
import { runInContext } from '../context/run-in-context';
import { logger } from '../utils/logging';
import { contentLibGetStandard, nodeLibConnectStandard } from './standard-functions';
import { getTimeTravelContext } from './run-with-time-travel';
import { getContentNodeKey } from '../utils/content-utils';
import { CONTENT_ROOT_REPO_ID, NAVNO_NODE_ROOT_PATH } from '../constants';

let timeTravelHooksEnabled = false;

// Inherited content has its version history in the root layer. If a locale layer has no version from the requested
// time, the content was inherited then, also if it has been unpublished or localized since.
const getRequestedVersion = (params: Parameters<typeof getContentVersionFromTime>[0]) =>
    getContentVersionFromTime(params) ??
    getContentVersionFromTime({ ...params, repoId: CONTENT_ROOT_REPO_ID });

// This function will hook content retrieval functions to retrieve data from
// the version at the requested timestamp. Only calls made with time travel
// context attributes will get this special functionality
export const hookLibsWithTimeTravel = () => {
    if (timeTravelHooksEnabled) {
        logger.error(`Time travel hooks are already enabled!`);
        return;
    }

    timeTravelHooksEnabled = true;

    (contentLib.get as typeof contentLibGetStandard) = function (args) {
        const timeTravelContext = getTimeTravelContext();

        if (!timeTravelContext) {
            // Catch errors here as a temp fix for contentLib.get throwing errors when attempting
            // to get a content which has been archived
            try {
                return contentLibGetStandard(args);
            } catch (e) {
                const context = contextLib.get();
                logger.warning(
                    `Error from contentLib.get - args: ${JSON.stringify(
                        args
                    )} - context: ${JSON.stringify(context)} - error: ${e}`
                );

                return null;
            }
        }

        const key = args?.key;

        // If the key is not defined, use standard functionality for error handling
        if (!key) {
            return contentLibGetStandard(args);
        }

        const {
            timeTravelTargetUnixTime,
            timeTravelRepoId,
            timeTravelBranch,
            timeTravelBaseContentKey,
        } = timeTravelContext;

        const requestedVersion = getRequestedVersion({
            nodeKey: getContentNodeKey(key),
            repoId: timeTravelRepoId,
            branch: timeTravelBranch,
            unixTime: timeTravelTargetUnixTime,
            getOldestIfNotFound: key === timeTravelBaseContentKey,
            localizedOnly: true,
        });

        if (!requestedVersion) {
            return null;
        }

        // If a content node version from the requested time was found, retrieve this
        // content with standard functionality
        return runInContext({ branch: 'draft', repository: requestedVersion.repoId }, () =>
            contentLibGetStandard({
                key: requestedVersion.nodeId,
                versionId: requestedVersion.versionId,
            })
        );
    };

    (nodeLib.connect as typeof nodeLibConnectStandard) = function (connectArgs) {
        const timeTravelContext = getTimeTravelContext();

        if (!timeTravelContext) {
            return nodeLibConnectStandard(connectArgs);
        }

        const {
            timeTravelTargetUnixTime,
            timeTravelRepoId,
            timeTravelBranch,
            timeTravelBaseNodeKey,
        } = timeTravelContext;

        const repoConnection = nodeLibConnectStandard(connectArgs);
        const repoGet = repoConnection.get.bind(repoConnection);

        // repo.get args can be a single key, or an array of keys, or an object
        // (or array of objects) with the shape { key: <id or path> }
        const getNodeKeysFromArgs = (args: Parameters<RepoConnection['get']>[0]): any => {
            if (typeof args === 'string') {
                return args;
            }

            if (Array.isArray(args)) {
                return args.map(getNodeKeysFromArgs);
            }

            if (args && typeof args === 'object') {
                return getNodeKeysFromArgs(args.key);
            }

            return null;
        };

        const getNode = (nodeKey: string) => {
            const requestedVersion = getRequestedVersion({
                nodeKey,
                repoId: timeTravelRepoId,
                branch: timeTravelBranch,
                unixTime: timeTravelTargetUnixTime,
                getOldestIfNotFound: nodeKey === timeTravelBaseNodeKey,
            });

            if (!requestedVersion) {
                return null;
            }

            // Templates should always resolve to the active version, to avoid inconsistent
            // component structures
            if (
                requestedVersion.nodePath.startsWith(NAVNO_NODE_ROOT_PATH + '/_templates ')
            ) {
                return repoGet(nodeKey);
            }

            const versionKey = {
                key: requestedVersion.nodeId,
                versionId: requestedVersion.versionId,
            };

            if (requestedVersion.repoId !== timeTravelRepoId) {
                return nodeLibConnectStandard({
                    ...connectArgs,
                    repoId: requestedVersion.repoId,
                }).get(versionKey);
            }

            return repoGet(versionKey);
        };

        repoConnection.get = function (getArgs) {
            const nodeKeys = getNodeKeysFromArgs(getArgs);
            if (!nodeKeys) {
                return null;
            }

            if (Array.isArray(nodeKeys)) {
                return nodeKeys.map(getNode);
            }

            return getNode(nodeKeys);
        };

        return repoConnection;
    };
};
