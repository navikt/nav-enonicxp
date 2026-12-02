import {
    getArchivePublicPath,
    getReferenceResolveTime,
    getTimeOutsideVersionError,
    getTimeParamError,
} from '@navno-app/lib/external-archive/replay';
import { nodeLibConnectStandard } from '@navno-app/lib/time-travel/standard-functions';

jest.mock('@navno-app/lib/time-travel/standard-functions', () => ({
    ...jest.requireActual('@navno-app/lib/time-travel/standard-functions'),
    nodeLibConnectStandard: jest.fn(),
}));

type ContentArg = Parameters<typeof getArchivePublicPath>[0];

// Content with only the fields these helpers use.
//
// nodeList and the content service read content from a repo, where _path starts with /content. stripPathPrefix()
// removes that part with CONTENT_ROOT_PATH from /lib/xp/content, which XP sets to '/content'. The tests' shared
// mock of /lib/xp/content has no CONTENT_ROOT_PATH, so the paths here start with /www.nav.no instead.
const content = (fields: Record<string, unknown>) => fields as unknown as ContentArg;

const page = (data: Record<string, unknown> = {}) =>
    content({
        _id: 'aaaaaaaa-1111-2222-3333-444444444444',
        _path: '/www.nav.no/no/person/eksempel',
        type: 'no.nav.navno:content-page-with-sidemenus',
        data,
        inherit: [],
    });

describe('getArchivePublicPath', () => {
    test('gives the custom path of a page in the default layer', () => {
        expect(getArchivePublicPath(page({ customPath: '/eksempel' }), 'no')).toBe('/eksempel');
    });

    test('adds the locale to the path of a localized page in another layer', () => {
        expect(getArchivePublicPath(page({ customPath: '/eksempel' }), 'en')).toBe('/eksempel/en');
    });

    test('gives the content path without the site for a page without a custom path', () => {
        expect(getArchivePublicPath(page(), 'no')).toBe('/no/person/eksempel');
    });

    test('gives no path for content that is not a page', () => {
        const fragment = content({
            _id: 'bbbbbbbb-1111-2222-3333-444444444444',
            _path: '/www.nav.no/fragmenter/kontakt',
            type: 'portal:fragment',
            data: {},
            inherit: [],
        });

        expect(getArchivePublicPath(fragment, 'no')).toBeUndefined();
    });
});

describe('getReferenceResolveTime', () => {
    const version = content({
        modifiedTime: '2026-01-01T10:00:00Z',
        createdTime: '2025-12-01T10:00:00Z',
    });

    test('uses the given time', () => {
        expect(getReferenceResolveTime(version, '2026-02-01T10:00:00Z')).toBe(
            '2026-02-01T10:00:00Z'
        );
    });

    test('uses the time the version was saved when no time is given', () => {
        expect(getReferenceResolveTime(version)).toBe('2026-01-01T10:00:00Z');
    });

    test('uses the creation time when the version has no modified time', () => {
        expect(getReferenceResolveTime(content({ createdTime: '2025-12-01T10:00:00Z' }))).toBe(
            '2025-12-01T10:00:00Z'
        );
    });
});

describe('getTimeParamError', () => {
    test('accepts a missing time', () => {
        expect(getTimeParamError(undefined, undefined)).toBeUndefined();
    });

    test('accepts a time in the form XP writes, together with a version', () => {
        expect(getTimeParamError('2026-02-01T10:00:00.123456789Z', 'v-1')).toBeUndefined();
    });

    test('rejects a time without a version', () => {
        expect(getTimeParamError('2026-02-01T10:00:00Z', undefined)).toBe(
            'Parameter time can only be used together with versionId'
        );
    });

    test('rejects a time that is not a date', () => {
        expect(getTimeParamError('yesterday', 'v-1')).toBe('Invalid time specified: yesterday');
    });
});

describe('getTimeOutsideVersionError', () => {
    const contentId = 'aaaaaaaa-1111-2222-3333-444444444444';

    // XP lists versions newest first. Only versions with a commitId have been published.
    const mockVersions = (
        hits: Array<{ versionId: string; timestamp: string; commitId?: string }>
    ) =>
        jest.mocked(nodeLibConnectStandard).mockReturnValue({
            get: () => ({ _id: contentId, _nodeType: 'content', inherit: [] }),
            findVersions: () => ({
                total: hits.length,
                hits: hits.map((hit) => ({ ...hit, nodeId: contentId, nodePath: '/content' })),
            }),
        } as never);

    const check = (versionId: string, time: string) =>
        getTimeOutsideVersionError({
            contentId,
            versionId,
            repoId: 'com.enonic.cms.default',
            time,
        });

    beforeEach(() => {
        mockVersions([
            { versionId: 'b', timestamp: '2026-03-10T10:00:00.000000000Z', commitId: 'c-2' },
            { versionId: 'draft', timestamp: '2026-01-20T10:00:00.000000000Z' },
            { versionId: 'a', timestamp: '2026-01-10T10:00:00.000000000Z', commitId: 'c-1' },
        ]);
    });

    test('accepts a time while the version was the published one, also after an unpublished save', () => {
        expect(check('a', '2026-02-01T10:00:00Z')).toBeUndefined();
    });

    test('rejects a time after the next version was published, and names that version', () => {
        expect(check('a', '2026-04-01T10:00:00Z')).toBe(
            'Version a was not the published version at 2026-04-01T10:00:00Z, version b was'
        );
    });

    test('rejects a time before the version was published', () => {
        expect(check('b', '2026-02-01T10:00:00Z')).toBe(
            'Version b was not the published version at 2026-02-01T10:00:00Z, version a was'
        );
    });

    test('accepts a time before the first published version for that version', () => {
        expect(check('a', '2025-12-01T10:00:00Z')).toBeUndefined();
    });

    test('rejects any time for content that was never published', () => {
        mockVersions([{ versionId: 'draft', timestamp: '2026-01-20T10:00:00.000000000Z' }]);

        expect(check('draft', '2026-02-01T10:00:00Z')).toBe(
            `Content ${contentId} has no published version to render at 2026-02-01T10:00:00Z`
        );
    });
});
