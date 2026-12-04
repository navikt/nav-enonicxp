const versions: Record<string, Record<string, unknown>> = {};
// The file of the content as it is now. The service must not return it for an older version.
const getBinary = jest.fn(() => 'current-file');
// The file of the requested version, from the Java bean
const readBinary = jest.fn(
    (_nodeId: string, versionId: string, _binaryReference: string): string | null =>
        `file-of-${versionId}`
);

const getRepoConnection = jest.fn(() => ({
    get: ({ versionId }: { versionId: string }) => versions[versionId] ?? null,
    getBinary,
}));
const runInContext = jest.fn((_context: unknown, callback: () => unknown) => callback());

jest.mock('@navno-app/lib/repos/repo-utils', () => ({ getRepoConnection }));
jest.mock('@navno-app/lib/context/run-in-context', () => ({ runInContext }));

import { Request } from '@enonic-types/core';
import { getLayersData } from '@navno-app/lib/localization/layers-data';
import { externalArchiveAttachmentService } from '@navno-app/services/externalArchive/attachment/attachment';

Object.defineProperty(globalThis, '__', {
    value: { newBean: () => ({ readBinary }) },
    configurable: true,
    writable: true,
});

const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

afterAll(() => {
    delete (globalThis as { __?: unknown }).__;
});

const addVersion = (versionId: string, publishFrom: string) => {
    versions[versionId] = {
        _id: 'statistikk',
        publish: { from: publishFrom },
        attachment: {
            name: 'statistikk.xlsx',
            mimeType: 'application/vnd.ms-excel',
            binary: 'statistikk.xlsx',
        },
    };
};

addVersion('published', '2024-03-01T10:00:00Z');
addVersion('scheduled', tomorrow());

const getAttachment = (versionId: string) =>
    externalArchiveAttachmentService({
        params: { id: 'statistikk', locale: 'no', versionId },
    } as unknown as Request);

describe('externalArchiveAttachmentService', () => {
    test('returns the file of the requested version, not the file as it is now', () => {
        const response = getAttachment('published');

        expect(response.status).toBe(200);
        expect(response.body).toBe('file-of-published');
        expect(readBinary).toHaveBeenCalledWith('statistikk', 'published', 'statistikk.xlsx');
        expect(getBinary).not.toHaveBeenCalled();
    });

    test('reads the file in the repository of the locale', () => {
        getAttachment('published');

        expect(runInContext).toHaveBeenCalledWith(
            { repository: getLayersData().localeToRepoIdMap.no, branch: 'draft', asAdmin: true },
            expect.any(Function)
        );
    });

    test('returns 500 with the reason when the file of the version cannot be read', () => {
        readBinary.mockImplementationOnce(() => {
            throw new Error('Cannot load binary with key [abc], not found');
        });

        const response = getAttachment('published');

        expect(response.status).toBe(500);
        expect(response.body).toEqual({
            msg: 'Failed to read binary from statistikk/no/published: Error: Cannot load binary with key [abc], not found',
        });
    });

    test('returns 500 when the version has no file with that name', () => {
        readBinary.mockReturnValueOnce(null);

        const response = getAttachment('published');

        expect(response.status).toBe(500);
        expect(response.body).toEqual({
            msg: 'Failed to fetch binary from statistikk/no/published',
        });
    });

    test('returns 404 for a version scheduled for publishing, without reading the file', () => {
        const response = getAttachment('scheduled');

        expect(response.status).toBe(404);
        expect(readBinary).not.toHaveBeenCalled();
        expect(getBinary).not.toHaveBeenCalled();
    });
});
