import * as contentLib from '/lib/xp/content';
import { Content } from '/lib/xp/content';
import { runInLocaleContext } from '@navno-app/lib/localization/locale-context';
import { findTargetContentAndLocale } from '@navno-app/services/sitecontent/common/find-target-content-and-locale';
import { sitecontentDraftResponse } from '@navno-app/services/sitecontent/draft/draft-response';
import { sitecontentNotFoundRedirect } from '@navno-app/services/sitecontent/public/not-found-redirects';

jest.mock('/lib/xp/content', () => ({ get: jest.fn() }));
jest.mock('@navno-app/lib/localization/layers-data', () => ({
    getLayersData: () => ({ defaultLocale: 'no' }),
    isValidLocale: (locale: string) => locale === 'no',
}));
jest.mock('@navno-app/lib/localization/locale-context', () => ({
    runInLocaleContext: jest.fn((_options, callback) => callback()),
}));
jest.mock('@navno-app/lib/cache/draft-cache', () => ({
    getFromDraftCache: (_id: string, _locale: string, resolve: () => unknown) => resolve(),
}));
jest.mock('@navno-app/services/sitecontent/common/content-response', () => ({
    sitecontentContentResponse: ({ baseContent }: { baseContent: Content }) => baseContent,
}));
jest.mock('@navno-app/services/sitecontent/common/find-target-content-and-locale', () => ({
    findTargetContentAndLocale: jest.fn(() => null),
}));
jest.mock('@navno-app/services/sitecontent/public/not-found-redirects', () => ({
    sitecontentNotFoundRedirect: jest.fn(() => null),
}));

const parentPath = '/www.nav.no/no/lokalt/innlandet/nyttig-';
const articlePath = 'vite/nav-var-koblingsboks-for-dorin-og-odd-kristian';
const storedPath = `${parentPath}a\u030a-${articlePath}`;
const storedArticle = {
    _id: 'stored-id',
    _path: storedPath,
    type: 'no.nav.navno:main-article',
} as Content;

const requestDraft = (idOrPath: string) =>
    sitecontentDraftResponse({ idOrPath, requestedLocale: 'no' });

describe('draft lookup for legacy paths containing decomposed å', () => {
    beforeEach(() => {
        jest.mocked(contentLib.get).mockImplementation(({ key }) =>
            key === storedPath ? storedArticle : null
        );
    });

    test.each(['\u00e5-', 'a -'])(
        'recovers the stored path from %j in the same draft layer',
        (part) => {
            expect(requestDraft(`${parentPath}${part}${articlePath}`)).toMatchObject({
                _id: storedArticle._id,
                _path: storedPath,
            });
            expect(runInLocaleContext).toHaveBeenLastCalledWith(
                { branch: 'draft', locale: 'no' },
                expect.any(Function)
            );
            expect(sitecontentNotFoundRedirect).not.toHaveBeenCalled();
        }
    );

    test('keeps an exact path match ahead of the fallback', () => {
        const path = `${parentPath}\u00e5-${articlePath}`;
        jest.mocked(contentLib.get).mockReturnValueOnce({
            ...storedArticle,
            _id: 'exact-id',
            _path: path,
        });

        expect(requestDraft(path)).toMatchObject({ _id: 'exact-id', _path: path });
        expect(contentLib.get).toHaveBeenCalledTimes(1);
    });

    test('keeps an existing custom or locale path match ahead of the fallback', () => {
        const path = `${parentPath}\u00e5-${articlePath}`;
        jest.mocked(findTargetContentAndLocale).mockReturnValueOnce({
            content: { ...storedArticle, _id: 'public-path-id' },
            locale: 'no',
        });

        expect(requestDraft(path)).toMatchObject({ _id: 'public-path-id' });
        expect(contentLib.get).toHaveBeenCalledTimes(1);
    });

    test('uses the original path for not-found handling if the repaired path also misses', () => {
        const path = `${parentPath}a -vite/missing`;

        expect(requestDraft(path)).toBeNull();
        expect(contentLib.get).toHaveBeenLastCalledWith({
            key: `${parentPath}a\u030a-vite/missing`,
        });
        expect(sitecontentNotFoundRedirect).toHaveBeenCalledWith({
            pathRequested: path,
            branch: 'draft',
        });
    });
});
