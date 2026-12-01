import { RecordedFetch } from '@navno-app/lib/time-travel/dependency-recorder';
import {
    getArchiveDependencies,
    getRecordingError,
} from '@navno-app/lib/external-archive/dependencies';
import { nodeLibConnectStandard } from '@navno-app/lib/time-travel/standard-functions';

jest.mock('@navno-app/lib/time-travel/standard-functions', () => ({
    ...jest.requireActual('@navno-app/lib/time-travel/standard-functions'),
    nodeLibConnectStandard: jest.fn(),
}));

const repoId = 'com.enonic.cms.default';

type TestVersion = { versionId: string; timestamp: string };

// Published versions, newest first, as XP lists them
const versionsById: Record<string, { path: string; type: string; versions: TestVersion[] }> = {
    page: {
        path: '/content/www.nav.no/side',
        type: 'no.nav.navno:content-page-with-sidemenus',
        versions: [
            { versionId: 'page-b', timestamp: '2026-03-10T10:00:00.000000000Z' },
            { versionId: 'page-a', timestamp: '2026-01-10T10:00:00.000000000Z' },
        ],
    },
    fragment: {
        path: '/content/www.nav.no/fragmenter/kontakt',
        type: 'portal:fragment',
        versions: [
            { versionId: 'fragment-2', timestamp: '2026-02-10T10:00:00.000000000Z' },
            { versionId: 'fragment-1', timestamp: '2025-12-05T10:00:00.000000000Z' },
        ],
    },
    global: {
        path: '/content/www.nav.no/globale-verdier/satser',
        type: 'no.nav.navno:global-value-set',
        versions: [{ versionId: 'global-1', timestamp: '2025-12-01T10:00:00.000000000Z' }],
    },
    later: {
        path: '/content/www.nav.no/fragmenter/ny',
        type: 'portal:fragment',
        versions: [{ versionId: 'later-1', timestamp: '2026-02-01T10:00:00.000000000Z' }],
    },
};

const toNodeVersion = (id: string, { versionId, timestamp }: TestVersion) => ({
    nodeId: id,
    versionId,
    timestamp,
    nodePath: versionsById[id].path,
    commitId: `commit-${versionId}`,
});

beforeEach(() => {
    jest.mocked(nodeLibConnectStandard).mockReturnValue({
        findVersions: ({ key }: { key: string }) => {
            const hits = (versionsById[key]?.versions ?? []).map((version) =>
                toNodeVersion(key, version)
            );
            return { total: hits.length, hits };
        },
        get: ({ key }: { key: string }) => ({ type: versionsById[key].type }),
    } as never);
});

// A fetch the time travel hooks recorded, with the version they picked
const fetched = (id: string, versionId?: string): RecordedFetch => {
    const version = versionsById[id].versions.find((v) => v.versionId === versionId);
    return {
        nodeKey: id,
        repoId,
        version: version ? { ...toNodeVersion(id, version), repoId } : null,
    };
};

const dependenciesAt = (time: string, fetches: RecordedFetch[]) =>
    getArchiveDependencies({ fetches, contentId: 'page', repoId, time });

describe('getArchiveDependencies', () => {
    test('lists each content once, with the version used and the next one', () => {
        const { dependencies } = dependenciesAt('2026-01-15T10:00:00Z', [
            fetched('page', 'page-a'),
            fetched('fragment', 'fragment-1'),
            fetched('fragment', 'fragment-1'),
            fetched('global', 'global-1'),
        ]);

        expect(dependencies).toEqual([
            {
                id: 'page',
                repoId,
                path: '/content/www.nav.no/side',
                type: 'no.nav.navno:content-page-with-sidemenus',
                usedVersionId: 'page-a',
                usedVersionTime: '2026-01-10T10:00:00.000000000Z',
                nextVersionId: 'page-b',
                nextVersionTime: '2026-03-10T10:00:00.000000000Z',
            },
            {
                id: 'fragment',
                repoId,
                path: '/content/www.nav.no/fragmenter/kontakt',
                type: 'portal:fragment',
                usedVersionId: 'fragment-1',
                usedVersionTime: '2025-12-05T10:00:00.000000000Z',
                nextVersionId: 'fragment-2',
                nextVersionTime: '2026-02-10T10:00:00.000000000Z',
            },
            {
                id: 'global',
                repoId,
                path: '/content/www.nav.no/globale-verdier/satser',
                type: 'no.nav.navno:global-value-set',
                usedVersionId: 'global-1',
                usedVersionTime: '2025-12-01T10:00:00.000000000Z',
                nextVersionId: null,
                nextVersionTime: null,
            },
        ]);
    });

    test('gives the next change of a fragment as the next change of the page', () => {
        const { nextChange } = dependenciesAt('2026-01-15T10:00:00Z', [
            fetched('page', 'page-a'),
            fetched('fragment', 'fragment-1'),
        ]);

        expect(nextChange).toEqual({
            time: '2026-02-10T10:00:00.000000000Z',
            causes: [
                {
                    id: 'fragment',
                    repoId,
                    path: '/content/www.nav.no/fragmenter/kontakt',
                    type: 'portal:fragment',
                    nextVersionId: 'fragment-2',
                },
            ],
        });
    });

    test('gives the next version of the page itself when nothing it uses changes before it', () => {
        const { nextChange } = dependenciesAt('2026-02-15T10:00:00Z', [
            fetched('page', 'page-a'),
            fetched('fragment', 'fragment-2'),
        ]);

        expect(nextChange?.time).toBe('2026-03-10T10:00:00.000000000Z');
        expect(nextChange?.causes.map((cause) => [cause.id, cause.nextVersionId])).toEqual([
            ['page', 'page-b'],
        ]);
    });

    test('describes content that was not published yet at the time by its first version', () => {
        const { dependencies, nextChange } = dependenciesAt('2026-01-15T10:00:00Z', [
            fetched('page', 'page-a'),
            fetched('later'),
        ]);

        expect(dependencies[1]).toEqual({
            id: 'later',
            repoId,
            path: '/content/www.nav.no/fragmenter/ny',
            type: 'portal:fragment',
            usedVersionId: null,
            usedVersionTime: null,
            nextVersionId: 'later-1',
            nextVersionTime: '2026-02-01T10:00:00.000000000Z',
        });
        expect(nextChange?.time).toBe('2026-02-01T10:00:00.000000000Z');
    });

    test('counts from the first version of the page when the time is before it, as time travel does', () => {
        // Time travel renders at the time of page-a, which already uses fragment-1
        const { nextChange } = dependenciesAt('2025-11-01T10:00:00Z', [
            fetched('page', 'page-a'),
            fetched('fragment', 'fragment-1'),
        ]);

        expect(nextChange?.time).toBe('2026-02-10T10:00:00.000000000Z');
    });

    test('gives no next change when nothing used is published again', () => {
        const { nextChange } = dependenciesAt('2026-03-15T10:00:00Z', [
            fetched('page', 'page-b'),
            fetched('global', 'global-1'),
        ]);

        expect(nextChange).toBeNull();
    });
});

describe('getRecordingError', () => {
    test('accepts fetches of the requested version', () => {
        expect(
            getRecordingError(
                [fetched('page', 'page-a'), fetched('fragment', 'fragment-1')],
                'page',
                'page-a'
            )
        ).toBeUndefined();
    });

    test('rejects fetches without the content itself, as when time travel is disabled', () => {
        expect(getRecordingError([], 'page', 'page-a')).toBe(
            'Time travel recorded no fetch of page, so what it depends on is unknown'
        );
    });

    test('rejects fetches of another version of the content', () => {
        expect(getRecordingError([fetched('page', 'page-b')], 'page', 'page-a')).toBe(
            'Time travel fetched version page-b of page, not page-a'
        );
    });
});
