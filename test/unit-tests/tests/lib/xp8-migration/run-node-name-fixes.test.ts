type FakeNode = { _id: string; _name: string; _path: string; _versionKey: string };

const mockRepos: Record<string, Record<string, FakeNode>> = {};
const mockMove = jest.fn();
const mockPushToMaster = jest.fn();
const mockAuditLog = jest.fn();
const mockAreLayerCopiesPublished = jest.fn(() => true);

const COMBINING_RING = '\u030a';

const mockGetRepoConnection = ({ branch }: { branch: string }) => ({
    branch,
    get: (id: string) => mockRepos[branch][id] ?? null,
    exists: (path: string) => Object.values(mockRepos[branch]).some((node) => node._path === path),
    findChildren: ({ parentKey }: { parentKey: string }) => {
        const parentPath = mockRepos[branch][parentKey]?._path;
        return {
            total: Object.values(mockRepos[branch]).filter((node) =>
                node._path.startsWith(`${parentPath}/`)
            ).length,
        };
    },
    query: ({ query }: { query: { like: { value: string } } }) => {
        const pathPrefix = query.like.value.replace(/\*$/, '');
        return {
            total: Object.values(mockRepos[branch]).filter((node) =>
                node._path.startsWith(pathPrefix)
            ).length,
        };
    },
    move: ({ source, target }: { source: string; target: string }) => {
        mockMove(branch, source, target);
        const node = mockRepos[branch][source];
        const parentPath = node._path.substring(0, node._path.lastIndexOf('/'));
        mockRepos[branch][source] = {
            ...node,
            _name: target,
            _path: `${parentPath}/${target}`,
            _versionKey: `${node._versionKey}-moved`,
        };
    },
});

jest.mock('/lib/xp/auditlog', () => ({ log: mockAuditLog }));
jest.mock('/lib/xp/common', () => ({
    sanitize: (name: string) => name.toLowerCase().replace(/\s+/g, '-'),
}));
jest.mock('@navno-app/lib/repos/repo-utils', () => ({
    getRepoConnection: mockGetRepoConnection,
}));
jest.mock('@navno-app/lib/utils/batched-query', () => ({
    batchedNodeQuery: ({ repo }: { repo: { branch: string } }) => ({
        hits: Object.values(mockRepos[repo.branch])
            .filter((node) => node._name.includes(COMBINING_RING))
            .map((node) => ({ id: node._id })),
    }),
}));
jest.mock('@navno-app/lib/xp8-migration/run-save-blocker-fixes', () => ({
    getContentRepoIds: () => ['com.enonic.cms.default'],
    areLayerCopiesPublished: mockAreLayerCopiesPublished,
    formatSkippedPushes: (paths: string[]) =>
        paths.length > 0 ? ['Ikke publisert:', ...paths] : [],
    toDisplayPath: (path: string) => path.replace(/^\/content/, ''),
    pushToMaster: (repo: unknown, nodeId: string) => {
        mockPushToMaster(nodeId);
        mockRepos.master[nodeId] = mockRepos.draft[nodeId];
    },
}));

import { fixXp8NodeNames } from '@navno-app/lib/xp8-migration/run-node-name-fixes';

const node = (id: string, name: string, versionKey: string, parentPath = '/content/lokalt') => ({
    _id: id,
    _name: name,
    _path: `${parentPath}/${name}`,
    _versionKey: versionKey,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockRepos.draft = {
        published: node('published', `nyttig-a${COMBINING_RING}-vite`, 'v1'),
        withDraftChanges: node('withDraftChanges', `ma${COMBINING_RING}ned`, 'v3'),
        archived: node('archived', `sykepenger-62-70a${COMBINING_RING}r`, 'v1', '/archive'),
        precomposed: node('precomposed', 'årsrapport', 'v1'),
        collision: node('collision', 'kapittel', 'v1', '/content/statistikk'),
        collides: node('collides', `kapittel${COMBINING_RING}`, 'v1', '/content/statistikk'),
    };
    mockRepos.master = {
        published: node('published', `nyttig-a${COMBINING_RING}-vite`, 'v1'),
        withDraftChanges: node('withDraftChanges', `ma${COMBINING_RING}ned`, 'v2'),
        precomposed: node('precomposed', 'årsrapport', 'v1'),
    };
});

describe('fixXp8NodeNames', () => {
    test('leaves out the published paths heading when no published path changes', () => {
        delete mockRepos.master.published;
        delete mockRepos.master.withDraftChanges;

        const summary = fixXp8NodeNames({ dryRun: true });

        expect(summary).toContain('(draft): 4 noder får nytt navn');
        expect(summary).not.toContain('Publiserte stier');
    });

    test('replaces decomposed "å" with "a" and publishes only where draft equals master', () => {
        fixXp8NodeNames({ dryRun: false });

        expect(mockRepos.draft.published._path).toBe('/content/lokalt/nyttig-a-vite');
        expect(mockRepos.master.published._path).toBe('/content/lokalt/nyttig-a-vite');
        expect(mockPushToMaster.mock.calls).toEqual([['published']]);

        // Unpublished draft edits stay unpublished; master is renamed on its own
        expect(mockRepos.draft.withDraftChanges._name).toBe('maned');
        expect(mockRepos.master.withDraftChanges._name).toBe('maned');
        expect(mockRepos.master.withDraftChanges._versionKey).toBe('v2-moved');

        expect(mockRepos.draft.archived._path).toBe('/archive/sykepenger-62-70ar');
    });

    test.each([
        [
            'it has published children, which a push would publish from draft',
            () => {
                mockRepos.master.child = node(
                    'child',
                    'barn',
                    'v1',
                    mockRepos.master.published._path
                );
            },
        ],
        [
            'a layer copy is not published as is',
            () => mockAreLayerCopiesPublished.mockReturnValueOnce(false),
        ],
    ])('does not publish the rename if %s', (_, setup) => {
        setup();

        const summary = fixXp8NodeNames({ dryRun: false });

        expect(mockPushToMaster).not.toHaveBeenCalled();
        expect(mockRepos.master.published._path).toBe('/content/lokalt/nyttig-a-vite');
        expect(mockRepos.master.published._versionKey).toBe('v1-moved');
        expect(summary).toContain('1 ikke publisert av hensyn til undernoder eller språklag');
        expect(summary).toContain(
            `Ikke publisert:\n/content/lokalt/nyttig-a${COMBINING_RING}-vite`
        );
    });

    test('gives content the name the normalization listener would, so draft and master stay equal', () => {
        mockRepos.draft.media = node('media', `Sted a${COMBINING_RING} sove.svg`, 'v1');
        mockRepos.master.media = mockRepos.draft.media;
        mockRepos.draft.archivedMedia = node(
            'archivedMedia',
            `Sted a${COMBINING_RING} sove.svg`,
            'v1',
            '/archive'
        );

        fixXp8NodeNames({ dryRun: false });

        expect(mockRepos.draft.media._name).toBe('sted-a-sove.svg');
        expect(mockRepos.master.media._name).toBe('sted-a-sove.svg');
        // The listener leaves archived content alone
        expect(mockRepos.draft.archivedMedia._name).toBe('Sted a sove.svg');
    });

    test('leaves precomposed "å" alone, since XP 8 accepts it', () => {
        fixXp8NodeNames({ dryRun: false });

        expect(mockMove).not.toHaveBeenCalledWith(
            expect.anything(),
            'precomposed',
            expect.anything()
        );
        expect(mockRepos.draft.precomposed._name).toBe('årsrapport');
    });

    test('adds a suffix when a sibling already has the new name', () => {
        fixXp8NodeNames({ dryRun: false });

        expect(mockRepos.draft.collides._path).toBe('/content/statistikk/kapittel-2');
        expect(mockRepos.draft.collision._path).toBe('/content/statistikk/kapittel');
    });

    test('logs each rename to the audit log', () => {
        fixXp8NodeNames({ dryRun: false });

        expect(mockAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'no.nav.navno.xp8-node-name-fix',
                objects: [
                    'com.enonic.cms.default:draft:published',
                    'com.enonic.cms.default:master:published',
                ],
            })
        );
    });

    test('changes nothing in a dry run, but reports what would be renamed', () => {
        const summary = fixXp8NodeNames({ dryRun: true });

        expect(mockMove).not.toHaveBeenCalled();
        expect(mockPushToMaster).not.toHaveBeenCalled();
        expect(mockAuditLog).not.toHaveBeenCalled();
        expect(summary).toContain('(draft): 4 noder får nytt navn, 1 også publisert');
        // The pushed node is not counted again in master
        expect(summary).toContain('(master): 1 noder får nytt navn');
    });

    test('lists the published paths which change with their new name, but not drafts or archived nodes', () => {
        const summary = fixXp8NodeNames({ dryRun: true });

        expect(summary).toContain('stier som endres, i ett eller flere språklag (2):');
        expect(summary).toContain(`/lokalt/ma${COMBINING_RING}ned → maned\n`);
        expect(summary).toContain(`/lokalt/nyttig-a${COMBINING_RING}-vite → nyttig-a-vite\n`);
        expect(summary).not.toContain('kapittel');
        expect(summary).not.toContain('sykepenger-62-70');
    });

    test('counts the published paths below a path renamed in master, since their URLs change too', () => {
        const parentPath = mockRepos.master.withDraftChanges._path;
        mockRepos.master.child = node('child', 'barn', 'v1', parentPath);
        mockRepos.master.grandchild = node('grandchild', 'barnebarn', 'v1', `${parentPath}/barn`);

        const summary = fixXp8NodeNames({ dryRun: true });

        expect(summary).toContain(`/lokalt/ma${COMBINING_RING}ned → maned (og 2 stier under)\n`);
    });

    test('lists the suffixed name of a published path whose new name was taken', () => {
        mockRepos.master.collision = mockRepos.draft.collision;
        mockRepos.master.collides = mockRepos.draft.collides;

        const summary = fixXp8NodeNames({ dryRun: true });

        expect(summary).toContain(`/statistikk/kapittel${COMBINING_RING} → kapittel-2`);
    });
});
