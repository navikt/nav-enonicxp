import * as contentLib from '/lib/xp/content';
import * as eventLib from '/lib/xp/event';
import * as taskLib from '/lib/xp/task';
import { APP_DESCRIPTOR } from '@constants';
import { initTestContents, initTestProjects } from './init-test-data';

// The contents need the navno content types, while navno needs the root project to exist when it
// starts. XP8 no longer creates the default project, so the projects are created first, and the
// contents when navno has started. This runs as a task, since waiting for layer sync would otherwise
// block the event thread that does the sync.
const generateContents = () => {
    taskLib.executeFunction({
        description: 'Generate test contents',
        func: () => {
            initTestContents();
            log.info('Finished generating test data');
        },
    });
};

log.info('Generating test data');

const createdProjects = initTestProjects();

log.info('Finished creating test projects');

if (!createdProjects) {
    log.info('Finished generating test data');
} else if (contentLib.getType(`${APP_DESCRIPTOR}:dynamic-page`)) {
    generateContents();
} else {
    eventLib.listener<{ eventType: string; applicationKey: string }>({
        type: 'application',
        localOnly: true,
        callback: (event) => {
            if (event.data.eventType === 'STARTED' && event.data.applicationKey === APP_DESCRIPTOR) {
                generateContents();
            }
        },
    });
}

__.disposer(() => {
    log.info('Test data generator is shutting down');
});
