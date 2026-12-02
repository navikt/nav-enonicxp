import { Content } from '/lib/xp/content';
import { contentTypesInSitemap } from '../contenttype-lists';
import { getPublicPath } from '../paths/public-path';
import { getUnixTimeFromDateTimeString } from '../utils/datetime-utils';
import { getContentVersionFromTime } from '../utils/version-utils';
import { getContentNodeKey } from '../utils/content-utils';

// Helpers for an archive that replays the history in XP: it lists content with nodeList, and gets each version
// from the content service.

// The content types that are pages on the site, the same types that the sitemap lists
const pageContentTypes: ReadonlySet<string> = new Set(contentTypesInSitemap);

// Returns where the site serves a version of a content as a page, such as /aap, or /aap/en for the English layer.
// Returns undefined for content that is not a page, such as a folder, a fragment, a global value or a file.
//
// An archive that fetches pages from the site needs this path. The _path of the content has no locale suffix,
// and is not the custom path that the site serves the page at.
export const getArchivePublicPath = (content: Content, locale: string): string | undefined =>
    pageContentTypes.has(content.type) ? getPublicPath(content, locale) : undefined;

// Returns the time that the content a version uses, such as fragments and global values, is resolved to when the
// version is rendered: the given time, or else the time the version was saved.
//
// A page gets no new version when a fragment or a global value it uses changes. An archive that replays the
// history passes the time of such a change, and gets the version as visitors saw it after the change.
export const getReferenceResolveTime = (content: Content, time?: string): string =>
    time || content.modifiedTime || content.createdTime;

// Returns why a time parameter can't be used, or undefined when it can or when it is missing. A time is only
// meaningful for a specific version, so it needs a versionId.
export const getTimeParamError = (time?: string, versionId?: string): string | undefined => {
    if (!time) {
        return undefined;
    }

    if (!versionId) {
        return 'Parameter time can only be used together with versionId';
    }

    // The XP runtime (Nashorn) lacks Number.isNaN, so the global isNaN is used
    if (isNaN(getUnixTimeFromDateTimeString(time))) {
        return `Invalid time specified: ${time}`;
    }

    return undefined;
};

// Returns why a version can't be rendered at a time, or undefined when it can.
//
// Time travel also picks the version of the content itself: the published version at the time, not the requested
// version. So the time has to be within the period when the requested version was the published one, from when it
// was saved until the next published version. A time before the first published version gives the first one.
// The arguments are the ones the time travel hooks use for the content, so the check matches what is rendered.
export const getTimeOutsideVersionError = ({
    contentId,
    versionId,
    repoId,
    time,
}: {
    contentId: string;
    versionId: string;
    repoId: string;
    time: string;
}): string | undefined => {
    const publishedVersion = getContentVersionFromTime({
        nodeKey: getContentNodeKey(contentId),
        unixTime: getUnixTimeFromDateTimeString(time),
        repoId,
        branch: 'master',
        getOldestIfNotFound: true,
        localizedOnly: true,
    });

    if (!publishedVersion) {
        return `Content ${contentId} has no published version to render at ${time}`;
    }

    if (publishedVersion.versionId !== versionId) {
        return `Version ${versionId} was not the published version at ${time}, version ${publishedVersion.versionId} was`;
    }

    return undefined;
};
