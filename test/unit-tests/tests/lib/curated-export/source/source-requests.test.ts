const getNode = jest.fn();
const getBinary = jest.fn();
const readTypedNode = jest.fn();
const readTypedBinary = jest.fn();
const getRepository = jest.fn();
const getRepositoryBinary = jest.fn();
// The Java bean that the external archive's attachment service reads the file of a version with
const readVersionBinary = jest.fn();

jest.mock('@navno-app/lib/curated-export/source/node-reader', () => ({
    getCuratedSourceNode: readTypedNode,
    getCuratedSourceBinary: readTypedBinary,
}));

jest.mock('@navno-app/lib/repos/repo-utils', () => ({
    getRepoConnection: jest.fn(() => ({ get: getNode, getBinary })),
}));
jest.mock('/lib/xp/repo', () => ({ get: getRepository, getBinary: getRepositoryBinary }));
jest.mock('@navno-app/lib/utils/logging', () => ({
    logger: { error: jest.fn() },
}));
jest.mock('@navno-app/lib/localization/layers-data', () => ({
    isValidLocale: (locale: string) => locale === 'no',
    getLayersData: () => ({ localeToRepoIdMap: { no: 'com.enonic.cms.default' } }),
}));

import {
    getCuratedSource as get,
    postCuratedSourceBatch as post,
} from '@navno-app/lib/curated-export/source/source-requests';
import { externalArchiveAttachmentService } from '@navno-app/services/externalArchive/attachment/attachment';
import * as authLib from '/lib/xp/auth';

Object.defineProperty(globalThis, '__', {
    value: { newBean: () => ({ readBinary: readVersionBinary }) },
    configurable: true,
    writable: true,
});

afterAll(() => {
    delete (globalThis as { __?: unknown }).__;
});

const request = (params: Record<string, string>) => ({ params }) as never;
const responseBody = (response: ReturnType<typeof get>) => JSON.parse(response.body as string);
const properties = [{ name: 'link', type: 'reference', value: 'linked-id' }];

describe('curated export source', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(authLib.hasRole).mockImplementation((role) => role === 'role:system.admin');
        getNode.mockReturnValue({
            _id: 'content-id',
            _path: '/content/www.nav.no/page',
            attachment: { name: 'document.pdf', binary: 'document.pdf' },
        });
        readTypedNode.mockImplementation(({ contentId, versionId }) => ({
            node: { ...getNode(), _id: contentId, _versionKey: versionId || 'version-id' },
            properties,
            binaryReferences: ['document.pdf'],
            manualOrderValue: '9007199254740993',
        }));
        readTypedBinary.mockImplementation((params) => getBinary(params));
    });

    it('rejects users without an administrative role', () => {
        jest.mocked(authLib.hasRole).mockReturnValue(false);

        const response = get(request({}));

        expect(response.status).toBe(403);
        expect(readTypedNode).not.toHaveBeenCalled();
        expect(getNode).not.toHaveBeenCalled();
    });

    it('denies console-login users for metadata and binary GET and batch POST', () => {
        jest.mocked(authLib.hasRole).mockImplementation(
            (role) => role === 'role:system.admin.login'
        );
        const params = {
            repository: 'com.enonic.cms.default',
            branch: 'draft',
            contentId: 'restricted-draft-id',
        };
        expect(get(request(params)).status).toBe(403);
        expect(get(request({ ...params, binaryReference: 'private.pdf' })).status).toBe(403);
        expect(
            post({
                contentType: 'application/json',
                body: JSON.stringify({ ...params, contentIds: [params.contentId] }),
            } as never).status
        ).toBe(403);
        expect(getNode).not.toHaveBeenCalled();
        expect(getBinary).not.toHaveBeenCalled();
        expect(readTypedNode).not.toHaveBeenCalled();
        expect(readTypedBinary).not.toHaveBeenCalled();
    });

    it('requires a JSON content type for batch POST', () => {
        const response = post({
            contentType: 'text/plain',
            body: JSON.stringify({
                repository: 'com.enonic.cms.default',
                branch: 'draft',
                contentIds: ['content-id'],
                versionIds: ['version-id'],
            }),
        } as never);

        expect(response.status).toBe(415);
        expect(readTypedNode).not.toHaveBeenCalled();
    });

    it.each([
        '/content/www.nav.no.evil/page',
        '/content/www.nav.no/../outside',
        '/content/www.nav.no//page',
        '/content/www.nav.no/%2e%2e/outside',
        '/content/other-site/page',
    ])('does not return content outside the canonical site boundary: %s', (_path) => {
        getNode.mockReturnValue({ _id: 'content-id', _path });
        expect(
            get(
                request({
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentId: 'content-id',
                })
            ).status
        ).toBe(404);
        expect(
            post({
                contentType: 'application/json',
                body: JSON.stringify({
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentIds: ['content-id'],
                    versionIds: ['version-id'],
                }),
            } as never).status
        ).toBe(500);
        expect(getBinary).not.toHaveBeenCalled();
    });

    it.each([
        { branch: 'other' },
        { contentId: '/identity/system' },
        { contentId: 'role:system.admin' },
        { repository: 'com.enonic.cms.other' },
    ])('rejects invalid source targets for both methods: %j', (override) => {
        const params = {
            repository: 'com.enonic.cms.default',
            branch: 'draft',
            contentId: 'content-id',
            ...override,
        };
        expect(get(request(params)).status).toBe(400);
        expect(
            post({
                contentType: 'application/json',
                body: JSON.stringify({
                    ...params,
                    contentIds: [params.contentId],
                    versionIds: ['version-id'],
                }),
            } as never).status
        ).toBe(400);
        expect(getNode).not.toHaveBeenCalled();
    });

    it('returns a selected node and its binary references', () => {
        const response = get(
            request({
                repository: 'com.enonic.cms.default',
                branch: 'master',
                contentId: 'content-id',
            })
        );

        expect(response.status).toBe(200);
        expect(responseBody(response)).toEqual(
            expect.objectContaining({
                properties,
                binaryReferences: ['document.pdf'],
                manualOrderValue: '9007199254740993',
            })
        );
        expect(readTypedNode).toHaveBeenCalledWith({
            repository: 'com.enonic.cms.default',
            branch: 'master',
            contentId: 'content-id',
        });
    });

    it('streams only a binary attached to the requested node', () => {
        const stream = { value: 'binary-stream' };
        getBinary.mockReturnValue(stream);
        const response = get(
            request({
                repository: 'com.enonic.cms.default',
                branch: 'master',
                contentId: 'content-id',
                versionId: 'version-id',
                binaryReference: 'document.pdf',
            })
        );

        expect(response).toEqual(expect.objectContaining({ status: 200, body: stream }));
        expect(readTypedBinary).toHaveBeenCalledWith({
            repository: 'com.enonic.cms.default',
            branch: 'master',
            contentId: 'content-id',
            versionId: 'version-id',
            binaryReference: 'document.pdf',
        });
    });

    it('exports every repeated singular attachment in GET and batch POST', () => {
        const binaryReferences = ['first.pdf', 'second.pdf', 'third.pdf'];
        readTypedNode.mockReturnValue({
            node: {
                _id: 'content-id',
                _versionKey: 'version-id',
                _path: '/content/www.nav.no/page',
                attachment: [
                    { name: 'first.pdf', binary: 'first.pdf' },
                    { name: 'second.pdf', binary: 'second.pdf' },
                ],
            },
            properties,
            binaryReferences,
            manualOrderValue: null,
        });
        const params = {
            repository: 'com.enonic.cms.default',
            branch: 'draft',
            contentId: 'content-id',
            versionId: 'version-id',
        };
        const getResponse = get(request(params));
        expect(getResponse.status).toBe(200);
        expect(responseBody(getResponse)).toMatchObject({ binaryReferences });
        const postResponse = post({
            contentType: 'application/json',
            body: JSON.stringify({
                ...params,
                contentIds: ['content-id'],
                versionIds: ['version-id'],
            }),
        } as never);
        expect(postResponse.status).toBe(200);
        expect(responseBody(postResponse)).toMatchObject({ nodes: [{ binaryReferences }] });
        binaryReferences.forEach((binaryReference) => {
            getBinary.mockReturnValue({ stream: binaryReference });
            expect(get(request({ ...params, binaryReference })).status).toBe(200);
            expect(readTypedBinary).toHaveBeenLastCalledWith({ ...params, binaryReference });
        });
    });

    it('preserves the external archive single-attachment contract after widening node types', () => {
        readVersionBinary.mockReturnValue({ stream: 'document.pdf' });
        expect(
            externalArchiveAttachmentService(
                request({
                    id: 'content-id',
                    versionId: 'version-id',
                    locale: 'no',
                })
            )
        ).toMatchObject({
            status: 200,
            body: { stream: 'document.pdf' },
            headers: { 'Content-Disposition': 'attachment; filename="document.pdf"' },
        });
        expect(readVersionBinary).toHaveBeenCalledWith('content-id', 'version-id', 'document.pdf');
    });

    it('does not pass an undefined binary reference from an unsupported archive attachment array', () => {
        getNode.mockReturnValue({
            attachment: [
                { name: 'first.pdf', binary: 'first.pdf' },
                { name: 'second.pdf', binary: 'second.pdf' },
            ],
        });
        expect(
            externalArchiveAttachmentService(
                request({
                    id: 'content-id',
                    versionId: 'version-id',
                    locale: 'no',
                })
            ).status
        ).toBe(404);
        expect(readVersionBinary).not.toHaveBeenCalled();
    });

    it('rejects repositories outside the curated project set', () => {
        const response = get(
            request({
                repository: 'system-repo',
                branch: 'master',
                contentId: 'content-id',
            })
        );

        expect(response.status).toBe(400);
        expect(getNode).not.toHaveBeenCalled();
    });

    it('rejects binary references not attached to the requested node', () => {
        const response = get(
            request({
                repository: 'com.enonic.cms.default',
                branch: 'master',
                contentId: 'content-id',
                versionId: 'version-id',
                binaryReference: 'other.pdf',
            })
        );

        expect(response.status).toBe(404);
        expect(getBinary).not.toHaveBeenCalled();
    });

    it.each([undefined, '', '../version', 'version:other'])(
        'rejects binary reads without a valid explicit version: %s',
        (versionId) => {
            const response = get({
                params: {
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentId: 'content-id',
                    binaryReference: 'document.pdf',
                    ...(versionId !== undefined && { versionId }),
                },
            } as never);
            expect(response.status).toBe(400);
            expect(readTypedNode).not.toHaveBeenCalled();
            expect(readTypedBinary).not.toHaveBeenCalled();
        }
    );

    it.each([
        undefined,
        [],
        ['only-one'],
        ['version-id', 'other-version', 'extra-version'],
        ['version-id', null],
        ['version-id', '../other'],
    ])('rejects invalid or non-parallel batch versions before any read: %j', (versionIds) => {
        const response = post({
            contentType: 'application/json',
            body: JSON.stringify({
                repository: 'com.enonic.cms.default',
                branch: 'draft',
                contentIds: ['content-id', 'other-id'],
                versionIds,
            }),
        } as never);
        expect(response.status).toBe(400);
        expect(readTypedNode).not.toHaveBeenCalled();
    });

    it.each([
        { _id: 'wrong-id', _versionKey: 'version-id' },
        { _id: 'content-id', _versionKey: 'wrong-version' },
    ])('refuses mismatched typed-reader identities before streaming bytes: %j', (identity) => {
        readTypedNode.mockReturnValue({
            node: { ...identity, _path: '/content/www.nav.no/page' },
            properties: [],
            binaryReferences: ['document.pdf'],
            manualOrderValue: null,
        });
        expect(
            get(
                request({
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentId: 'content-id',
                    versionId: 'version-id',
                    binaryReference: 'document.pdf',
                })
            ).status
        ).toBe(409);
        expect(readTypedBinary).not.toHaveBeenCalled();
        expect(
            post({
                contentType: 'application/json',
                body: JSON.stringify({
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentIds: ['content-id'],
                    versionIds: ['version-id'],
                }),
            } as never).status
        ).toBe(500);
    });

    it('checks the versioned node root before allowing an otherwise attached binary', () => {
        readTypedNode.mockReturnValue({
            node: {
                _id: 'content-id',
                _versionKey: 'version-id',
                _path: '/content/www.nav.no.evil/page',
            },
            properties: [],
            binaryReferences: ['document.pdf'],
            manualOrderValue: null,
        });
        expect(
            get(
                request({
                    repository: 'com.enonic.cms.default',
                    branch: 'draft',
                    contentId: 'content-id',
                    versionId: 'version-id',
                    binaryReference: 'document.pdf',
                })
            ).status
        ).toBe(404);
        expect(readTypedBinary).not.toHaveBeenCalled();
    });

    it('returns node metadata in validated batches', () => {
        const response = post({
            contentType: 'application/json',
            body: JSON.stringify({
                repository: 'com.enonic.cms.default',
                branch: 'master',
                contentIds: ['content-id', 'other-id'],
                versionIds: ['version-id', 'other-version'],
            }),
        } as never);

        expect(response.status).toBe(200);
        expect(responseBody(response).nodes).toHaveLength(2);
        expect(getNode).toHaveBeenCalledTimes(2);
        expect(readTypedNode).toHaveBeenNthCalledWith(1, {
            repository: 'com.enonic.cms.default',
            branch: 'master',
            contentId: 'content-id',
            versionId: 'version-id',
        });
        expect(readTypedNode).toHaveBeenNthCalledWith(2, {
            repository: 'com.enonic.cms.default',
            branch: 'master',
            contentId: 'other-id',
            versionId: 'other-version',
        });
        expect(responseBody(response)).toMatchObject({
            nodes: [
                { properties, manualOrderValue: '9007199254740993' },
                { properties, manualOrderValue: '9007199254740993' },
            ],
        });
    });

    it('serializes GET and POST as JSON strings to preserve typed nulls across the XP response boundary', () => {
        const source = {
            node: {
                _id: 'content-id',
                _versionKey: 'version-id',
                _path: '/content/www.nav.no/page',
            },
            properties: [
                { name: 'to', type: 'dateTime', value: null },
                { name: 'group', type: 'property-set', value: null },
                {
                    name: 'nested',
                    type: 'property-set',
                    value: [
                        { name: 'to', type: 'dateTime', value: null },
                        { name: 'maximum', type: 'long', value: '9223372036854775807' },
                    ],
                },
            ],
            binaryReferences: [],
            manualOrderValue: null,
        };
        readTypedNode.mockReturnValue(source);
        const params = {
            repository: 'com.enonic.cms.default',
            branch: 'draft',
            contentId: 'content-id',
            versionId: 'version-id',
        };
        const responses = [
            get(request(params)),
            post({
                contentType: 'application/json',
                body: JSON.stringify({
                    ...params,
                    contentIds: [params.contentId],
                    versionIds: [params.versionId],
                }),
            } as never),
        ];
        responses.forEach((response) => {
            expect(response.status).toBe(200);
            expect(response.contentType).toBe('application/json');
            expect(typeof response.body).toBe('string');
        });
        expect(responseBody(responses[0])).toEqual(source);
        expect(responseBody(responses[1])).toEqual({ nodes: [source] });
    });

    it('rejects metadata batches larger than 100 nodes', () => {
        const response = post({
            contentType: 'application/json',
            body: JSON.stringify({
                repository: 'com.enonic.cms.default',
                branch: 'master',
                contentIds: Array.from({ length: 101 }, (_, index) => `content-${index}`),
            }),
        } as never);

        expect(response.status).toBe(400);
        expect(getNode).not.toHaveBeenCalled();
    });

    describe('project icons', () => {
        const projectWithIcon = (icon: Record<string, unknown> | undefined) => ({
            id: 'com.enonic.cms.default',
            data: { 'com-enonic-cms': { displayName: 'Nav.no', ...(icon && { icon }) } },
        });

        it('streams the stored project icon from the project repository', () => {
            getRepository.mockReturnValue(
                projectWithIcon({ binary: 'icon', mimeType: 'image/png', name: 'Rød.png' })
            );
            getRepositoryBinary.mockReturnValue('icon-stream');

            const response = get(request({ project: 'default' }));

            expect(getRepository).toHaveBeenCalledWith('com.enonic.cms.default');
            expect(getRepositoryBinary).toHaveBeenCalledWith({
                repoId: 'com.enonic.cms.default',
                binaryReference: 'icon',
            });
            expect(response).toEqual({
                status: 200,
                contentType: 'image/png',
                headers: {
                    'Cache-Control': 'no-store',
                    'Content-Disposition': 'attachment',
                    'Content-Security-Policy': "default-src 'none'; sandbox",
                    'X-Content-Type-Options': 'nosniff',
                },
                body: 'icon-stream',
            });
        });

        it('answers 204 when the project has no icon', () => {
            getRepository.mockReturnValue(projectWithIcon(undefined));

            const response = get(request({ project: 'default' }));

            expect(response.status).toBe(204);
            expect(response.body).toBeUndefined();
            expect(getRepositoryBinary).not.toHaveBeenCalled();
        });

        it('does not pass on a stored non-image content type', () => {
            getRepository.mockReturnValue(
                projectWithIcon({ binary: 'icon', mimeType: 'text/html' })
            );

            expect(get(request({ project: 'default' })).contentType).toBe(
                'application/octet-stream'
            );
        });

        it('rejects projects outside the curated project set before reading repositories', () => {
            for (const project of ['', 'other', '../system-repo']) {
                expect(get(request({ project })).status).toBe(400);
            }
            expect(getRepository).not.toHaveBeenCalled();
        });

        it('requires the same administrative role as content reads', () => {
            jest.mocked(authLib.hasRole).mockReturnValue(false);

            expect(get(request({ project: 'default' })).status).toBe(403);
            expect(getRepository).not.toHaveBeenCalled();
        });

        it('reports repository read failures as a server error', () => {
            getRepository.mockImplementation(() => {
                throw new Error('boom');
            });

            const response = get(request({ project: 'default' }));

            expect(response.status).toBe(500);
            expect(responseBody(response)).toEqual({ message: 'Failed to read project icon' });
        });
    });
});
