const mockListeners: Record<string, (event: unknown) => void> = {};
const mockExecuteFunction = jest.fn();
const mockUpdatePressNews = jest.fn();

jest.mock('/lib/xp/event', () => ({
    listener: ({ type, callback }: { type: string; callback: (event: unknown) => void }) => {
        mockListeners[type] = callback;
    },
    send: jest.fn(),
}));
jest.mock('/lib/xp/task', () => ({ executeFunction: mockExecuteFunction }));
jest.mock('/lib/xp/content', () => ({ CONTENT_ROOT_PATH: '/content' }));
jest.mock('@navno-app/lib/localization/layers-data', () => ({
    getLayersData: () => ({ repoIdToLocaleMap: { 'com.enonic.cms.default': 'no' } }),
}));
jest.mock('@navno-app/lib/search/config', () => ({
    getExternalSearchConfig: () => ({ _id: 'search-config' }),
    revalidateExternalSearchConfigCache: jest.fn(),
}));
jest.mock('@navno-app/lib/search/update-one', () => ({}));
jest.mock('@navno-app/lib/search/update-references', () => ({}));
jest.mock('@navno-app/lib/cluster-utils/main-datanode', () => ({ isMainDatanode: () => true }));
jest.mock('@navno-app/lib/search/document-builder/field-resolvers/metatags', () => ({
    updateSearchMetatagsPressNews: mockUpdatePressNews,
}));

import {
    activateExternalSearchIndexEventHandlers,
    pauseExternalSearchUpdates,
    resumeExternalSearchUpdates,
} from '@navno-app/lib/search/event-handlers';

const nodeEvent = (type: string) => ({
    type,
    data: {
        nodes: [
            {
                id: 'content-id',
                path: '/content/www.nav.no/side',
                branch: 'master',
                repo: 'com.enonic.cms.default',
            },
        ],
    },
});

const sendNodeEvent = (type: string) =>
    mockListeners['(node.pushed|node.deleted)'](nodeEvent(type));

activateExternalSearchIndexEventHandlers();

beforeEach(() => {
    jest.clearAllMocks();
    resumeExternalSearchUpdates();
});

describe('search event handlers while paused', () => {
    test('skips document updates from publishing', () => {
        pauseExternalSearchUpdates(60000);

        sendNodeEvent('node.pushed');

        expect(mockExecuteFunction).not.toHaveBeenCalled();
        expect(mockUpdatePressNews).toHaveBeenCalledWith('content-id');
    });

    test('still removes documents when content is unpublished', () => {
        pauseExternalSearchUpdates(60000);

        sendNodeEvent('node.deleted');

        expect(mockExecuteFunction).toHaveBeenCalledTimes(1);
    });

    test('updates documents from publishing when resumed', () => {
        pauseExternalSearchUpdates(60000);
        resumeExternalSearchUpdates();

        sendNodeEvent('node.pushed');

        expect(mockExecuteFunction).toHaveBeenCalledTimes(1);
    });
});
