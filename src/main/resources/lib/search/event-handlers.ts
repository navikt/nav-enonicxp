import * as eventLib from '/lib/xp/event';
import * as taskLib from '/lib/xp/task';
import { CONTENT_ROOT_PATH } from '/lib/xp/content';
import { logger } from '../utils/logging';
import { customListenerType } from '../utils/events';
import { CONTENT_ROOT_REPO_ID } from '../constants';
import { getLayersData } from '../localization/layers-data';
import { getExternalSearchConfig, revalidateExternalSearchConfigCache } from './config';
import { updateExternalSearchDocumentForContent } from './update-one';
import { updateExternalSearchDocumentsForAllReferences } from './update-references';
import { isMainDatanode } from '../cluster-utils/main-datanode';
import { updateSearchMetatagsPressNews } from './document-builder/field-resolvers/metatags';

let isActive = false;

// XP7: the pause is only used by the XP 8 fix job (lib/xp8-migration). Remove it with the job.
const PAUSE_EVENT = 'pauseExternalSearchUpdates';

// A time limit rather than a flag, so a job which crashes cannot leave the updates paused
let pausedUntil = 0;

// For batch jobs which push content without changing what is indexed
export const pauseExternalSearchUpdates = (pauseMs: number) => {
    pausedUntil = Date.now() + pauseMs;
    eventLib.send({ type: PAUSE_EVENT, distributed: true, data: { pausedUntil } });
};

export const resumeExternalSearchUpdates = () => {
    pausedUntil = 0;
    eventLib.send({ type: PAUSE_EVENT, distributed: true, data: { pausedUntil } });
};

const runSearchDocumentUpdateTask = (contentId: string, repoId: string) => {
    taskLib.executeFunction({
        description: `Update external search index for ${contentId} in ${repoId}`,
        func: () => {
            try {
                updateExternalSearchDocumentForContent(contentId, repoId);
                updateExternalSearchDocumentsForAllReferences(contentId, repoId);
            } catch (e) {
                logger.critical(
                    `Error while running search index update for ${contentId} in ${repoId} - ${e}`
                );
            }
        },
    });
};

export const activateExternalSearchIndexEventHandlers = () => {
    if (isActive) {
        logger.error(
            `Attempted to activate search index event handlers, but handlers were already active!`
        );
        return;
    }

    isActive = true;

    revalidateExternalSearchConfigCache();
    updateSearchMetatagsPressNews();

    eventLib.listener<{ pausedUntil: number }>({
        type: customListenerType(PAUSE_EVENT),
        localOnly: false,
        callback: (event) => {
            pausedUntil = event.data.pausedUntil;
        },
    });

    eventLib.listener({
        type: '(node.pushed|node.deleted)',
        callback: (event) => {
            const searchConfig = getExternalSearchConfig();
            if (!searchConfig) {
                logger.critical(`No search config found - could not run event handler!`);
                return;
            }

            event.data.nodes.forEach((nodeData) => {
                const { repoIdToLocaleMap } = getLayersData();

                if (
                    nodeData.branch !== 'master' ||
                    !nodeData.path.startsWith(CONTENT_ROOT_PATH) ||
                    !repoIdToLocaleMap[nodeData.repo]
                ) {
                    return;
                }

                if (nodeData.repo === CONTENT_ROOT_REPO_ID && nodeData.id === searchConfig._id) {
                    revalidateExternalSearchConfigCache();
                    return;
                }

                updateSearchMetatagsPressNews(nodeData.id);

                if (!isMainDatanode()) {
                    return;
                }

                // XP7: the pause skips only document updates from publishing. Unpublishing still
                // removes documents, since the full search update afterwards only adds and updates.
                if (event.type === 'node.pushed' && Date.now() < pausedUntil) {
                    return;
                }

                runSearchDocumentUpdateTask(nodeData.id, nodeData.repo);
            });
        },
        localOnly: false,
    });

    logger.info('Started event listener for external search index updates');
};
