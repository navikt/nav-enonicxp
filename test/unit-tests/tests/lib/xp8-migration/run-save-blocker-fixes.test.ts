type FakeNode = {
    _id: string;
    _path: string;
    _versionKey: string;
    x?: Record<string, any>;
    inherit?: string[];
};

const ROOT_REPO = 'com.enonic.cms.default';
const LAYER_REPO = 'com.enonic.cms.navno-nynorsk';

// Root repo nodes by branch. Layer nodes by branch in mockLayerRepos.
const mockRepos: Record<string, Record<string, FakeNode>> = {};
const mockLayerRepos: Record<string, Record<string, FakeNode>> = {};
const mockLocaleToRepoIdMap: Record<string, string> = {};
const mockPush = jest.fn();
const mockModify = jest.fn();
const mockToggleCacheDefer = jest.fn();
const mockPauseSearch = jest.fn();
const mockResumeSearch = jest.fn();
const mockBranchNodes = (repoId: string, branch: string) =>
    (repoId === LAYER_REPO ? mockLayerRepos : mockRepos)[branch];

const mockBatchedNodeQuery = jest.fn(({ repo }: { repo: { repoId: string } }) => ({
    hits: Object.keys(mockBranchNodes(repo.repoId, 'draft')).map((id) => ({ id })),
}));

const mockGetRepoConnection = ({ repoId, branch }: { repoId: string; branch: string }) => ({
    repoId,
    get: (ids: string | string[]) =>
        Array.isArray(ids)
            ? ids.map((id) => mockBranchNodes(repoId, branch)[id] ?? null)
            : (mockBranchNodes(repoId, branch)[ids] ?? null),
    query: () => ({ total: 0 }),
    modify: ({ key, editor }: { key: string; editor: (node: FakeNode) => FakeNode }) => {
        mockModify(branch, key);
        const nodes = mockBranchNodes(repoId, branch);
        const node = editor(JSON.parse(JSON.stringify(nodes[key])));
        nodes[key] = { ...node, _versionKey: `${node._versionKey}-fixed` };
    },
    push: ({ key }: { key: string }) => {
        mockPush(key);
        mockBranchNodes(repoId, 'master')[key] = mockBranchNodes(repoId, 'draft')[key];
        return { success: [key], failed: [], deleted: [] };
    },
});

jest.mock('/lib/xp/task', () => ({ progress: jest.fn() }));
jest.mock('@navno-app/lib/repos/repo-utils', () => ({
    getRepoConnection: mockGetRepoConnection,
}));
jest.mock('@navno-app/lib/localization/layers-data', () => ({
    getLayersData: () => ({ localeToRepoIdMap: mockLocaleToRepoIdMap }),
}));
jest.mock('@navno-app/lib/utils/batched-query', () => ({
    batchedNodeQuery: mockBatchedNodeQuery,
}));
jest.mock('@navno-app/lib/cache/invalidate-event-defer', () => ({
    toggleCacheInvalidationOnNodeEvents: mockToggleCacheDefer,
}));
jest.mock('@navno-app/lib/search/event-handlers', () => ({
    pauseExternalSearchUpdates: mockPauseSearch,
    resumeExternalSearchUpdates: mockResumeSearch,
}));

import { fixXp8SaveBlockers } from '@navno-app/lib/xp8-migration/run-save-blocker-fixes';

const nodeWithObsoleteMixin = (id: string, versionKey: string): FakeNode => ({
    _id: id,
    _path: `/content/${id}`,
    _versionKey: versionKey,
    x: { 'no-nav-navno': { cmsStatus: { status: 'approved' } } },
});

beforeEach(() => {
    jest.clearAllMocks();
    Object.keys(mockLocaleToRepoIdMap).forEach((locale) => delete mockLocaleToRepoIdMap[locale]);
    mockLocaleToRepoIdMap.no = ROOT_REPO;
    mockLayerRepos.draft = {};
    mockLayerRepos.master = {};
    mockRepos.draft = {
        published: nodeWithObsoleteMixin('published', 'v1'),
        withDraftChanges: nodeWithObsoleteMixin('withDraftChanges', 'v3'),
    };
    mockRepos.master = {
        published: nodeWithObsoleteMixin('published', 'v1'),
        withDraftChanges: nodeWithObsoleteMixin('withDraftChanges', 'v2'),
    };
});

describe('fixXp8SaveBlockers', () => {
    test('publishes the fix only where draft is unchanged since it was published', () => {
        fixXp8SaveBlockers({ dryRun: false });

        expect(mockPush.mock.calls).toEqual([['published']]);
        expect(mockModify.mock.calls).toEqual([
            ['draft', 'published'],
            ['draft', 'withDraftChanges'],
            ['master', 'withDraftChanges'],
        ]);
        expect(mockRepos.master.published).toBe(mockRepos.draft.published);
        expect(mockRepos.master.withDraftChanges._versionKey).toBe('v2-fixed');
        expect(mockRepos.draft.withDraftChanges.x?.['no-nav-navno']?.cmsStatus).toBeUndefined();
    });

    test('pauses cache invalidation and search updates during a real run', () => {
        fixXp8SaveBlockers({ dryRun: false });

        expect(mockToggleCacheDefer.mock.calls).toEqual([
            [expect.objectContaining({ shouldDefer: true })],
            [{ shouldDefer: false }],
        ]);
        expect(mockPauseSearch).toHaveBeenCalledTimes(1);
        expect(mockResumeSearch).toHaveBeenCalledTimes(1);
    });

    test('resumes cache invalidation and search updates when the run fails', () => {
        mockBatchedNodeQuery.mockImplementationOnce(() => {
            throw new Error('query failed');
        });

        expect(() => fixXp8SaveBlockers({ dryRun: false })).toThrow('query failed');
        expect(mockToggleCacheDefer).toHaveBeenLastCalledWith({ shouldDefer: false });
        expect(mockResumeSearch).toHaveBeenCalledTimes(1);
    });

    test('changes nothing in a dry run, but reports what would be published', () => {
        const summary = fixXp8SaveBlockers({ dryRun: true });

        expect(mockModify).not.toHaveBeenCalled();
        expect(mockPush).not.toHaveBeenCalled();
        expect(mockToggleCacheDefer).not.toHaveBeenCalled();
        expect(summary).toContain('(draft): 2 av 2 noder, 1 også publisert');
        expect(summary).toContain('(master): 2 av 2 noder');
    });

    test('does not publish in the root repo if a non-localized layer copy is not published', () => {
        mockLocaleToRepoIdMap.nn = LAYER_REPO;
        const layerCopy = (versionKey: string): FakeNode => ({
            _id: 'published',
            _path: '/content/published',
            _versionKey: versionKey,
            inherit: ['CONTENT', 'PARENT', 'NAME', 'SORT'],
        });
        mockLayerRepos.draft = { published: layerCopy('l1') };

        const summary = fixXp8SaveBlockers({ dryRun: false });

        // publish-events.ts would otherwise publish the layer copy as well
        expect(mockPush).not.toHaveBeenCalled();
        expect(mockModify).toHaveBeenCalledWith('master', 'published');
        expect(summary).toContain('1 ikke publisert av hensyn til språklag');
        expect(summary).toContain(
            'Ikke publisert, vises som endret i Content Studio (1 noder i 1 stier, se loggen for repo):\n/content/published'
        );
    });

    test.each([
        ['localized', ['PARENT', 'NAME', 'SORT'], {}],
        [
            'published as is',
            ['CONTENT', 'PARENT', 'NAME', 'SORT'],
            { published: { _id: 'published', _path: '/content/published', _versionKey: 'l1' } },
        ],
    ])('publishes in the root repo if the layer copy is %s', (_, inherit, layerMaster) => {
        mockLocaleToRepoIdMap.nn = LAYER_REPO;
        mockLayerRepos.draft = {
            published: {
                _id: 'published',
                _path: '/content/published',
                _versionKey: 'l1',
                inherit,
            },
        };
        mockLayerRepos.master = layerMaster;

        fixXp8SaveBlockers({ dryRun: false });

        expect(mockPush.mock.calls).toEqual([['published']]);
    });
});
