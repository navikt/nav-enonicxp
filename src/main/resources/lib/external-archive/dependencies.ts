import { Content } from '/lib/xp/content';
import { NodeVersion } from '/lib/xp/node';
import { RecordedFetch } from '../time-travel/dependency-recorder';
import { nodeLibConnectStandard } from '../time-travel/standard-functions';
import { getNodeVersions, getTargetUnixTime } from '../utils/version-utils';
import { getUnixTimeFromDateTimeString } from '../utils/datetime-utils';
import { getContentNodeKey } from '../utils/content-utils';

// What a version rendered at a time depends on, for an archive that replays the history. The time travel hooks
// record the content they fetch (lib/time-travel/dependency-recorder.ts). For each of them, this finds the version
// that was used and the next one, which time travel picks from the time it was saved.
//
// Content that is found by queries is not recorded, such as opening hours, form alerts, chapters, office editorial
// content and chat. Neither is the default page template, which Guillotine finds in Java. A change to them is not
// a next change.

export type ArchiveDependency = {
    // The node id, or the requested key if the content did not exist at the time
    id: string;
    repoId: string;
    // From the version used, or from the next version if the content was not published yet at the time
    path: string | null;
    type: string | null;
    // Empty if the content did not exist or was not published yet at the time
    usedVersionId: string | null;
    usedVersionTime: string | null;
    // Empty if nothing was published after the time
    nextVersionId: string | null;
    nextVersionTime: string | null;
};

// When the page can look different next, and which content changes then. If the page itself is one of the
// causes, the archive continues with its next version.
export type ArchiveNextChange = {
    time: string;
    causes: Array<Pick<ArchiveDependency, 'id' | 'repoId' | 'path' | 'type' | 'nextVersionId'>>;
};

type VersionInRepo = NodeVersion & { repoId: string };

const getContentType = (version: VersionInRepo) =>
    nodeLibConnectStandard({ repoId: version.repoId, branch: 'draft' }).get<Content>({
        key: version.nodeId,
        versionId: version.versionId,
    })?.type ?? null;

// Time travel picks the newest published version saved at or before the time, in whole seconds
// (getContentVersionFromTime). The first published version saved after the time is the next one it can pick.
const findNextVersion = (nodeKey: string, repoId: string, afterUnixTime: number) =>
    getNodeVersions({ nodeKey, repoId, branch: 'master' }).reduce<NodeVersion | null>(
        (earliest, version) => {
            const unixTime = getUnixTimeFromDateTimeString(version.timestamp);
            if (unixTime <= afterUnixTime) {
                return earliest;
            }

            return !earliest || unixTime < getUnixTimeFromDateTimeString(earliest.timestamp)
                ? version
                : earliest;
        },
        null
    );

const getFetchedId = (fetch: RecordedFetch) => fetch.version?.nodeId ?? fetch.nodeKey;

const toDependencies = (fetches: RecordedFetch[], afterUnixTime: number) => {
    const dependencies: Record<string, ArchiveDependency> = {};

    fetches.forEach((fetch) => {
        const { version } = fetch;
        const id = getFetchedId(fetch);
        const repoId = version?.repoId ?? fetch.repoId;
        const key = `${repoId}:${id}`;
        if (dependencies[key]) {
            return;
        }

        const nextVersion = findNextVersion(id, repoId, afterUnixTime);
        const describedBy = version ?? (nextVersion && { ...nextVersion, repoId });

        dependencies[key] = {
            id,
            repoId,
            path: describedBy?.nodePath ?? null,
            type: describedBy ? getContentType(describedBy) : null,
            usedVersionId: version?.versionId ?? null,
            usedVersionTime: version?.timestamp ?? null,
            nextVersionId: nextVersion?.versionId ?? null,
            nextVersionTime: nextVersion?.timestamp ?? null,
        };
    });

    return Object.keys(dependencies).map((key) => dependencies[key]);
};

const findNextChange = (dependencies: ArchiveDependency[]): ArchiveNextChange | null => {
    const changing = dependencies.filter((dependency) => dependency.nextVersionTime);
    if (changing.length === 0) {
        return null;
    }

    const earliest = Math.min(
        ...changing.map((dependency) => getUnixTimeFromDateTimeString(dependency.nextVersionTime))
    );
    const causes = changing.filter(
        (dependency) => getUnixTimeFromDateTimeString(dependency.nextVersionTime) === earliest
    );

    return {
        time: causes[0].nextVersionTime as string,
        causes: causes.map(({ id, repoId, path, type, nextVersionId }) => ({
            id,
            repoId,
            path,
            type,
            nextVersionId,
        })),
    };
};

// Returns why the fetches of a render can't be used to find its dependencies, or undefined when they can.
//
// The content itself is always fetched. If it is missing, nothing was recorded, for example because time travel is
// disabled. The archive would then think the page never changes again.
export const getRecordingError = (
    fetches: RecordedFetch[],
    contentId: string,
    versionId: string
): string | undefined => {
    const contentFetches = fetches.filter((fetch) => getFetchedId(fetch) === contentId);
    if (contentFetches.length === 0) {
        return `Time travel recorded no fetch of ${contentId}, so what it depends on is unknown`;
    }

    const otherVersionFetch = contentFetches.find(
        (fetch) => fetch.version?.versionId !== versionId
    );
    if (otherVersionFetch) {
        return `Time travel fetched version ${otherVersionFetch.version?.versionId} of ${contentId}, not ${versionId}`;
    }

    return undefined;
};

export const getArchiveDependencies = ({
    fetches,
    contentId,
    repoId,
    time,
}: {
    fetches: RecordedFetch[];
    contentId: string;
    repoId: string;
    time: string;
}) => {
    // The time time travel used: before the first version of the content, the time of that version
    const afterUnixTime = getTargetUnixTime({
        nodeKey: getContentNodeKey(contentId),
        requestedUnixTime: getUnixTimeFromDateTimeString(time),
        repoId,
        branch: 'master',
    });

    const dependencies = toDependencies(fetches, afterUnixTime);

    return { dependencies, nextChange: findNextChange(dependencies) };
};
