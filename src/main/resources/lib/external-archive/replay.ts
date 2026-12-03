import { Content } from '/lib/xp/content';
import { NodeVersion } from '/lib/xp/node';
import { contentTypesInSitemap } from '../contenttype-lists';
import { getLayersData } from '../localization/layers-data';
import { getPublicPath } from '../paths/public-path';
import { getRepoConnection } from '../repos/repo-utils';
import { getUnixTimeFromDateTimeString } from '../utils/datetime-utils';
import { logger } from '../utils/logging';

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

// A version, and the locale of the layer it is in. A version from before the layers migration is in another
// layer than the content is in now.
type VersionInLayer = NodeVersion & { locale: string };

// Returns when a version was committed, or undefined when it has no commit or the commit can't be read.
const getCommittedTime = ({
    commitId,
    versionId,
    nodeId,
    locale,
}: VersionInLayer): string | undefined => {
    if (!commitId) {
        return undefined;
    }

    try {
        const repo = getRepoConnection({
            repoId: getLayersData().localeToRepoIdMap[locale],
            branch: 'draft',
            asAdmin: true,
        });

        return repo.getCommit({ id: commitId })?.timestamp;
    } catch (e) {
        // The versions are still listed, without this time
        logger.error(
            `Failed to get commit ${commitId} of version ${versionId} of ${nodeId} in ${locale}: ${e}`
        );
        return undefined;
    }
};

// Returns the versions with the time each one was committed, as committedTime.
//
// A publish commits the versions it pushes to master, so the time of the commit is the time of the publish.
// The timestamp of a version is the time it was saved. Content that is online gets no new version when an edit
// of it is published: the version that was saved is pushed as it is. For a version that was saved on a Monday
// and published on the Tuesday, timestamp is the Monday and committedTime is the Tuesday.
//
// A version that was scheduled is committed when it is scheduled, and is public from its publishFromTime. An
// archive that dates a version by when visitors got it uses the later of committedTime and publishFromTime.
//
// This is one lookup for each version, so it is only done for the versions that the content service lists.
export const withCommittedTime = <Version extends VersionInLayer>(
    versions: Version[]
): (Version & { committedTime?: string })[] =>
    versions.map((version) => {
        const committedTime = getCommittedTime(version);
        return committedTime ? { ...version, committedTime } : version;
    });
