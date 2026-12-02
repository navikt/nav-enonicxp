import * as authLib from '/lib/xp/auth';
import {
    APP_DESCRIPTOR,
    LAYERS_ANON_USER,
    LAYERS_ID_PROVIDER,
    SYSTEM_ID_PROVIDER,
    SYSTEM_USER,
} from '@constants';

export const LAYERS_ANON_USER_PRINCIPAL = `user:${LAYERS_ID_PROVIDER}:${LAYERS_ANON_USER}` as const;

// XP8 has no role:cms.cm.app; navno's runInContext gives the system user its project role instead
export const initSystemUsers = () => {
    authLib.createUser({
        name: SYSTEM_USER,
        idProvider: SYSTEM_ID_PROVIDER,
        email: 'system.user@nav.no',
    });

    // The vhost mappings for layers and the Guillotine loopback log in through navno's id provider
    authLib.createIdProvider({
        key: LAYERS_ID_PROVIDER,
        displayName: LAYERS_ID_PROVIDER,
        idProviderConfig: { applicationKey: APP_DESCRIPTOR },
    });

    authLib.createUser({
        name: LAYERS_ANON_USER,
        idProvider: LAYERS_ID_PROVIDER,
        displayName: LAYERS_ANON_USER,
    });
};
