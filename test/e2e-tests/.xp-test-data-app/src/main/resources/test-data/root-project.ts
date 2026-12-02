import * as projectLib from '/lib/xp/project';
import { APP_DESCRIPTOR, CONTENT_LOCALE_DEFAULT, CONTENT_ROOT_PROJECT_ID } from '@constants';

// XP8 does not create the default project on an empty instance, as XP7 did
export const initRootProject = () => {
    try {
        projectLib.create({
            id: CONTENT_ROOT_PROJECT_ID,
            displayName: 'nav.no',
            language: CONTENT_LOCALE_DEFAULT,
            publicRead: true,
            siteConfig: [{ applicationKey: APP_DESCRIPTOR }],
        });
    } catch (e: any) {
        log.error(`Creating root project ${CONTENT_ROOT_PROJECT_ID} failed - ${e.toString()}`);
    }
};
