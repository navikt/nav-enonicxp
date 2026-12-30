type TestVersion = {
    versionId: string;
    nodeId: string;
    nodePath: string;
    timestamp: string;
    commitId?: string;
};

type TestNode = { _nodeType: 'content'; inherit?: string[] };

type GetArgs = { key: string; versionId?: string };

const ROOT_REPO = 'com.enonic.cms.default';
const NYNORSK_REPO = 'com.enonic.cms.navno-nynorsk';

const CONTENT_ID = 'content-id';

let publishedInNynorsk: TestNode | null;
let versions: Record<string, TestVersion[]>;
let contextRepo: string;

const contentLib = {
    __esModule: true,
    get: (({ versionId }) => ({ versionId, repoId: contextRepo })) as (args: GetArgs) => unknown,
};

// mock-xp does not implement findVersions
const nodeLib = {
    __esModule: true,
    connect: ({ repoId }: { repoId: string; branch: string }) => ({
        get: (args: string | GetArgs): unknown => {
            const versionId = typeof args === 'string' ? undefined : args.versionId;
            if (!versionId) {
                return publishedInNynorsk;
            }

            const hasVersion = versions[repoId]?.some((version) => version.versionId === versionId);
            return hasVersion ? { versionId, repoId } : null;
        },
        findVersions: () => {
            const hits = versions[repoId] ?? [];
            return { hits, total: hits.length, count: hits.length };
        },
    }),
};

jest.mock('/lib/xp/content', () => contentLib);

jest.mock('/lib/xp/node', () => nodeLib);

jest.mock('@navno-app/lib/context/run-in-context', () => ({
    runInContext: ({ repository }: { repository: string }, callback: () => unknown) => {
        contextRepo = repository;
        return callback();
    },
}));

// A page in the nynorsk layer, as it was on 23 August 2024
jest.mock('@navno-app/lib/time-travel/run-with-time-travel', () => ({
    getTimeTravelContext: () => ({
        timeTravelTargetUnixTime: getUnixTimeFromDateTimeString('2024-08-23T13:38:39.093Z'),
        timeTravelRepoId: NYNORSK_REPO,
        timeTravelBranch: 'master',
        timeTravelBaseContentKey: 'page-id',
        timeTravelBaseNodeKey: 'page-id',
    }),
}));

import { hookLibsWithTimeTravel } from '@navno-app/lib/time-travel/time-travel-hooks';
import { getUnixTimeFromDateTimeString } from '@navno-app/lib/utils/datetime-utils';

const version = (versionId: string, timestamp: string): TestVersion => ({
    versionId,
    nodeId: CONTENT_ID,
    nodePath: '/content/www.nav.no/innhold',
    timestamp,
    commitId: `commit-${versionId}`,
});

hookLibsWithTimeTravel();

// Guillotine gets a content with contentLib.get, and then its components with nodeLib.connect
const lookups: [string, () => unknown][] = [
    ['contentLib.get', () => contentLib.get({ key: CONTENT_ID })],
    [
        'nodeLib.connect',
        () => nodeLib.connect({ repoId: NYNORSK_REPO, branch: 'draft' }).get(CONTENT_ID),
    ],
];

describe.each(lookups)('%s with time travel in a locale layer', (_, getContent) => {
    beforeEach(() => {
        publishedInNynorsk = null;
        versions = { [ROOT_REPO]: [version('root', '2024-08-23T13:32:11.110Z')] };
    });

    test('finds inherited content which is still published', () => {
        publishedInNynorsk = { _nodeType: 'content', inherit: ['CONTENT'] };
        // Published to the layer by propagatePublishEventsToLayers, which makes no commit
        versions[NYNORSK_REPO] = [
            { ...version('nynorsk-copy', '2024-08-23T13:32:12.000Z'), commitId: undefined },
        ];

        expect(getContent()).toEqual({ versionId: 'root', repoId: ROOT_REPO });
    });

    test('finds inherited content which has been unpublished since', () => {
        versions = {
            [ROOT_REPO]: [
                version('root-unpublished', '2024-10-31T08:16:04.007Z'),
                version('root', '2024-08-23T13:32:11.110Z'),
            ],
            [NYNORSK_REPO]: [version('nynorsk-archived', '2024-10-31T08:19:37.440Z')],
        };

        expect(getContent()).toEqual({ versionId: 'root', repoId: ROOT_REPO });
    });

    test('finds inherited content which has been localized since', () => {
        publishedInNynorsk = { _nodeType: 'content' };
        versions[NYNORSK_REPO] = [version('nynorsk', '2024-12-01T10:00:00.000Z')];

        expect(getContent()).toEqual({ versionId: 'root', repoId: ROOT_REPO });
    });

    test('prefers the localized version when the layer has one from the requested time', () => {
        publishedInNynorsk = { _nodeType: 'content' };
        versions[NYNORSK_REPO] = [version('nynorsk', '2024-08-01T10:00:00.000Z')];

        expect(getContent()).toEqual({ versionId: 'nynorsk', repoId: NYNORSK_REPO });
    });

    test('returns null when no layer has a version from the requested time', () => {
        versions = { [ROOT_REPO]: [version('root', '2025-01-01T10:00:00.000Z')] };

        expect(getContent()).toBeNull();
    });
});
