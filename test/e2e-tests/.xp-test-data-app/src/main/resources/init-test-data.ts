import * as projectLib from '/lib/xp/project';
import { CONTENT_ROOT_REPO_ID } from '@constants';
import { initLayers } from './test-data/layers';
import { initRootProject } from './test-data/root-project';
import { runAsAdmin } from './utils/context';
import { initContents } from './test-data/contents';
import { initSystemUsers } from './test-data/users';

// Returns false if the projects already exist
export const initTestProjects = () =>
    runAsAdmin(() => {
        if (projectLib.list().length > 0) {
            log.info('Already populated with test data - skipping');
            return false;
        }

        initSystemUsers();
        initRootProject();
        initLayers();
        return true;
    });

// XP8 runs the main controller without a repository/branch
export const initTestContents = () =>
    runAsAdmin(() => initContents(), { repository: CONTENT_ROOT_REPO_ID, branch: 'draft' });
