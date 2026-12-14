import {
    getArchivePublicPath,
    getReferenceResolveTime,
    getTimeParamError,
} from '@navno-app/lib/external-archive/replay';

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
