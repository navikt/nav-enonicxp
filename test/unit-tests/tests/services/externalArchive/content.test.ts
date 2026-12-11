// The versions of the content as the version list has them: every committed version, newest first
const allVersions = [
    {
        versionId: 'v-2',
        nodeId: 'page',
        nodePath: '/content/www.nav.no/eksempel',
        timestamp: '2026-06-01T12:00:00Z',
        commitId: 'published-on-tuesday',
        locale: 'no',
        displayName: 'Eksempel',
        modifiedTime: '2026-06-01T12:00:00Z',
        type: 'no.nav.navno:content-page-with-sidemenus',
        publishFromTime: '2026-01-01T08:00:00Z',
    },
    {
        versionId: 'v-1',
        nodeId: 'page',
        nodePath: '/content/www.nav.no/eksempel',
        timestamp: '2026-01-01T08:00:00Z',
        commitId: 'first-publish',
        locale: 'no',
        displayName: 'Eksempel',
        modifiedTime: '2026-01-01T08:00:00Z',
        type: 'no.nav.navno:content-page-with-sidemenus',
        publishFromTime: '2026-01-01T08:00:00Z',
    },
];

const commits: Record<string, { id: string; timestamp: string }> = {
    'published-on-tuesday': { id: 'published-on-tuesday', timestamp: '2026-06-02T07:00:00Z' },
    'first-publish': { id: 'first-publish', timestamp: '2026-01-01T08:00:01Z' },
};
const getCommit = jest.fn(({ id }: { id: string }) => commits[id] ?? null);
const getRepoConnection = jest.fn(() => ({ getCommit }));

// The versions that the service lists: here every version but the oldest one
const getVersionsForExternalArchive = jest.fn((versions: unknown[]) => versions.slice(0, 1));

const page = {
    _id: 'page',
    _path: '/www.nav.no/eksempel',
    _versionKey: 'v-2',
    type: 'no.nav.navno:content-page-with-sidemenus',
    data: {},
    inherit: [],
};

jest.mock('@navno-app/lib/repos/repo-utils', () => ({ getRepoConnection }));
jest.mock('@navno-app/lib/external-archive/get-content', () => ({
    getContentForExternalArchive: () => ({ content: page, isArchived: false }),
}));
jest.mock('@navno-app/lib/external-archive/get-archived-content', () => ({
    getArchivedContent: () => null,
}));
jest.mock('@navno-app/lib/guillotine/queries/run-sitecontent-query', () => ({
    runSitecontentGuillotineQuery: () => ({ _id: 'page' }),
}));
jest.mock('@navno-app/lib/localization/locale-context', () => ({
    runInLocaleContext: (_context: unknown, callback: () => unknown) => callback(),
}));
jest.mock('@navno-app/lib/time-travel/run-with-time-travel', () => ({
    runInTimeTravelContext: (_options: unknown, callback: () => unknown) => callback(),
}));
jest.mock('@navno-app/lib/time-travel/get-published-versions', () => ({
    getAllVersions: () => allVersions,
    getVersionsForExternalArchive,
}));

import { Request } from '@enonic-types/core';
import { externalArchiveContentService } from '@navno-app/services/externalArchive/content/content';

const getContent = () =>
    externalArchiveContentService({
        params: { id: 'page', locale: 'no' },
    } as unknown as Request);

describe('externalArchiveContentService', () => {
    test('lists each version with the time of its commit, next to the time it was saved', () => {
        const response = getContent();

        expect(response.status).toBe(200);
        expect((response.body as { versions: unknown[] }).versions).toEqual([
            {
                ...allVersions[0],
                // Saved on Monday 1 June, and published the day after
                committedTime: '2026-06-02T07:00:00Z',
            },
        ]);
    });

    test('looks up the commit of the versions that it lists only', () => {
        getContent();

        expect(getCommit).toHaveBeenCalledTimes(1);
        expect(getCommit).toHaveBeenCalledWith({ id: 'published-on-tuesday' });
    });
});
