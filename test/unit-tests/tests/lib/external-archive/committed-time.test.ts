// The commits of the repository, by id. XP has the time of a publish in the commit that the publish made.
const commits: Record<string, { id: string; timestamp: string }> = {};
const getCommit = jest.fn(({ id }: { id: string }) => commits[id] ?? null);
const getRepoConnection = jest.fn((_params: Record<string, unknown>) => ({ getCommit }));

jest.mock('@navno-app/lib/repos/repo-utils', () => ({ getRepoConnection }));

import { getLayersData } from '@navno-app/lib/localization/layers-data';
import { withCommittedTime } from '@navno-app/lib/external-archive/replay';

const addCommit = (id: string, timestamp: string) => {
    commits[id] = { id, timestamp };
};

// A version that was saved on Monday 1 June 2026
const version = (fields: Record<string, unknown> = {}) => ({
    versionId: 'v-1',
    nodeId: 'aaaaaaaa-1111-2222-3333-444444444444',
    nodePath: '/content/www.nav.no/eksempel',
    timestamp: '2026-06-01T12:00:00Z',
    locale: 'no',
    ...fields,
});

addCommit('published-on-tuesday', '2026-06-02T07:00:00.123Z');
addCommit('published-on-friday', '2026-06-05T07:00:00Z');

describe('withCommittedTime', () => {
    test('gives a version the time of its commit, and keeps its other fields', () => {
        const saved = version({ commitId: 'published-on-tuesday', displayName: 'Eksempel' });

        expect(withCommittedTime([saved])).toEqual([
            { ...saved, committedTime: '2026-06-02T07:00:00.123Z' },
        ]);
    });

    test('gives each version the time of its own commit, in the same order', () => {
        const versions = [
            version({ versionId: 'v-2', commitId: 'published-on-friday' }),
            version({ versionId: 'v-1', commitId: 'published-on-tuesday' }),
        ];

        expect(withCommittedTime(versions).map((listed) => listed.committedTime)).toEqual([
            '2026-06-05T07:00:00Z',
            '2026-06-02T07:00:00.123Z',
        ]);
    });

    test('reads the commit in the repository of the layer that the version is in', () => {
        withCommittedTime([version({ commitId: 'published-on-tuesday', locale: 'en' })]);

        expect(getRepoConnection).toHaveBeenCalledTimes(1);
        expect(getRepoConnection).toHaveBeenCalledWith({
            repoId: getLayersData().localeToRepoIdMap.en,
            branch: 'draft',
            asAdmin: true,
        });
        expect(getCommit).toHaveBeenCalledWith({ id: 'published-on-tuesday' });
    });

    test('gives a version without a commit no time, and looks nothing up', () => {
        const uncommitted = version();

        expect(withCommittedTime([uncommitted])).toEqual([uncommitted]);
        expect(getRepoConnection).not.toHaveBeenCalled();
    });

    test('gives a version no time when XP has no commit with its commit id', () => {
        const withUnknownCommit = version({ commitId: 'unknown' });

        expect(withCommittedTime([withUnknownCommit])).toEqual([withUnknownCommit]);
    });

    test('lists every version when a commit can not be read, and that version has no time', () => {
        getCommit.mockImplementationOnce(() => {
            throw new Error('The commit index is not available');
        });
        const unreadable = version({ versionId: 'v-2', commitId: 'published-on-friday' });
        const readable = version({ versionId: 'v-1', commitId: 'published-on-tuesday' });

        expect(withCommittedTime([unreadable, readable])).toEqual([
            unreadable,
            { ...readable, committedTime: '2026-06-02T07:00:00.123Z' },
        ]);
    });
});
