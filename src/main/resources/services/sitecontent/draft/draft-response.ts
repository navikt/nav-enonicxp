import * as contentLib from '/lib/xp/content';
import { Content } from '/lib/xp/content';
import { logger } from '../../../lib/utils/logging';
import { getLayersData, isValidLocale } from '../../../lib/localization/layers-data';
import { runInLocaleContext } from '../../../lib/localization/locale-context';
import { getContentLocaleRedirectTarget, isMedia } from '../../../lib/utils/content-utils';
import { contentTypesRenderedByEditorFrontend } from '../../../lib/contenttype-lists';
import { ContentDescriptor } from '../../../types/content-types/content-config';
import { sitecontentContentResponse, SitecontentResponse } from '../common/content-response';
import { findTargetContentAndLocale as findTargetContentPublic } from '../common/find-target-content-and-locale';
import { sitecontentNotFoundRedirect } from '../public/not-found-redirects';
import { isUUID } from '../../../lib/utils/uuid';
import { getFromDraftCache } from '../../../lib/cache/draft-cache';
import { NAVNO_ROOT_PATH } from '../../../lib/constants';

const resolveWithGuillotine = (content: Content, locale: string) => {
    return getFromDraftCache(content._id, locale, () =>
        sitecontentContentResponse({ baseContent: content, branch: 'draft', locale })
    );
};

const contentTypesForGuillotineQuery: ReadonlySet<ContentDescriptor> = new Set(
    contentTypesRenderedByEditorFrontend
);

const isGuillotineResolvable = (content: Content) =>
    contentTypesForGuillotineQuery.has(content.type) || isMedia(content);

const findTargetContent = (idOrPath: string, locale?: string) => {
    if (!locale) {
        logger.error(`No locale was specified for draft request: "${idOrPath}"`);
    }

    const localeActual = isValidLocale(locale) ? locale : getLayersData().defaultLocale;

    const getDraftContent = (key: string) =>
        runInLocaleContext({ locale: localeActual, branch: 'draft' }, () =>
            contentLib.get({ key })
        );
    const content = getDraftContent(idOrPath);

    if (content) {
        return {
            content,
            locale: localeActual,
        };
    }

    // Try to resolve the requested path via the public path resolver, which takes custom paths
    // and implicit locale paths into account. This ensures the site in the editor preview can be
    // navigated, even with our public URL structure
    if (isUUID(idOrPath)) {
        return null;
    }

    const publicPathTarget = findTargetContentPublic({ path: idOrPath, branch: 'draft' });
    if (publicPathTarget || !idOrPath.startsWith(`${NAVNO_ROOT_PATH}/`)) {
        return publicPathTarget;
    }

    // Legacy XP7 paths can contain a + U+030A. Preview URLs can arrive with a composed
    // character or with a space where Jetty stripped the ring from the widget header.
    const restoredPath = idOrPath.replace(/\u00e5|a (?=[-/]|$)/g, 'a\u030a');
    if (restoredPath === idOrPath) {
        return null;
    }

    const legacyContent = getDraftContent(restoredPath);
    return legacyContent ? { content: legacyContent, locale: localeActual } : null;
};

export const sitecontentDraftResponse = ({
    idOrPath,
    requestedLocale,
}: {
    idOrPath: string;
    requestedLocale?: string;
}): SitecontentResponse => {
    const target = findTargetContent(idOrPath, requestedLocale);
    if (!target) {
        // UUID-requests should only return an exact target
        return isUUID(idOrPath)
            ? null
            : sitecontentNotFoundRedirect({ pathRequested: idOrPath, branch: 'draft' });
    }

    const { content, locale } = target;

    // If the content type can not be resolved through Guillotine, just return the raw content,
    // which is used to show certain info in place of the normal preview
    const contentResolved = isGuillotineResolvable(content)
        ? resolveWithGuillotine(content, locale)
        : { ...content, contentLayer: locale };

    const localeRedirectTarget = getContentLocaleRedirectTarget(content);
    if (contentResolved && localeRedirectTarget) {
        (contentResolved as any).redirectToLayer = localeRedirectTarget;
    }

    return contentResolved;
};
