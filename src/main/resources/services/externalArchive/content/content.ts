import { Request } from '@enonic-types/core';
import { Content, getType } from '/lib/xp/content';
import { runSitecontentGuillotineQuery } from '../../../lib/guillotine/queries/run-sitecontent-query';
import { getLayersData, isValidLocale } from '../../../lib/localization/layers-data';
import { runInTimeTravelContext } from '../../../lib/time-travel/run-with-time-travel';
import {
  getAllVersions,
  getVersionsForExternalArchive,
  VersionReferenceEnriched,
} from '../../../lib/time-travel/get-published-versions';
import { getContentForExternalArchive } from '../../../lib/external-archive/get-content';
import { runInLocaleContext } from '../../../lib/localization/locale-context';
import { getArchivedContent } from '../../../lib/external-archive/get-archived-content';
import {
  getArchivePublicPath,
  getReferenceResolveTime,
  getTimeOutsideVersionError,
  getTimeParamError,
} from '../../../lib/external-archive/replay';

type Response = {
  contentRaw: Content & { locale: string; originalContentTypeName: string | undefined };
  contentRenderProps?: Record<string, unknown> | null;
  versions: VersionReferenceEnriched[];
  // e.g. /aap or /aap/en. Missing for content that is not a page.
  publicPath?: string;
};

const resolveCurrentContent = (content: Content, locale: string) => {
  return runInLocaleContext({ locale, branch: 'draft', asAdmin: true }, () =>
    runSitecontentGuillotineQuery(content, 'draft')
  );
};

// Ensures all referenced contents are resolved to versions matching the timestamp of the specified content, or
// matching `time` when it is given. With `time`, a fragment or a global value that changed after the version was
// saved is resolved to the version that was current at `time`.
const resolveToContentTimestamp = (content: Content, locale: string, time?: string) => {
  return runInTimeTravelContext(
    {
      dateTime: getReferenceResolveTime(content, time),
      repoId: getLayersData().localeToRepoIdMap[locale],
      branch: 'master',
      baseContentKey: content._id,
    },
    () => runSitecontentGuillotineQuery(content, 'draft')
  );
};

const getContentRenderProps = (
  content: Content,
  locale: string,
  versionId: string | undefined,
  isArchived: boolean,
  time: string | undefined
) => {
  const resolveToTs = !!versionId;
  // Archived content is rendered from its archived version as it is. `time` is not used for it.
  if (isArchived) {
    return getArchivedContent(
      content._id,
      getLayersData().localeToRepoIdMap[locale],
      undefined,
      versionId
    );
  }

  return resolveToTs
    ? resolveToContentTimestamp(content, locale, time)
    : resolveCurrentContent(content, locale);
};

export const externalArchiveContentService = (req: Request) => {
  const id = req.params.id as string;
  const versionId = req.params.versionId as string;
  const locale = req.params.locale as string;
  // Optional, when present -> render the version that matches versionId at this time
  const time = req.params.time as string | undefined;

  if (!id || !locale) {
    return {
      status: 400,
      contentType: 'application/json',
      body: {
        msg: 'Parameters id and locale are required',
      },
    };
  }

  if (!isValidLocale(locale)) {
    return {
      status: 400,
      contentType: 'application/json',
      body: {
        msg: `Invalid locale specified: ${locale}`,
      },
    };
  }

  const timeError = getTimeParamError(time, versionId);
  if (timeError) {
    return {
      status: 400,
      contentType: 'application/json',
      body: {
        msg: timeError,
      },
    };
  }

  const { content, isArchived } = getContentForExternalArchive({
    contentId: id,
    versionId,
    locale,
  });

  if (!content) {
    return {
      status: 404,
      contentType: 'application/json',
      body: {
        msg: `Content not found for ${id}/${locale}/${versionId}`,
      },
    };
  }

  // Archived content is rendered from its archived version, without time travel
  const outsideVersionError =
    time && !isArchived
      ? getTimeOutsideVersionError({
          contentId: content._id,
          versionId,
          repoId: getLayersData().localeToRepoIdMap[locale],
          time,
        })
      : undefined;
  if (outsideVersionError) {
    return {
      status: 400,
      contentType: 'application/json',
      body: {
        msg: outsideVersionError,
      },
    };
  }

  const contentRenderProps = getContentRenderProps(content, locale, versionId, isArchived, time);
  const allVersions = getAllVersions(content._id, locale);
  const versionsWithUnpublishedTime = allVersions.map((version) => ({
    ...version,
    ...getArchivedOrUnpublishedTime(version.versionId, allVersions),
  }));
  const archivedAndUnpublishedTime = getArchivedOrUnpublishedTime(
    content._versionKey,
    allVersions
  );

  const publishedVersions = getVersionsForExternalArchive(versionsWithUnpublishedTime);
  const originalContentTypeName = getOriginalContentTypeName(content, publishedVersions);
  // The path of this version, so it is the URL the page had then, also if it has moved since
  const publicPath = getArchivePublicPath(content, locale);

  return {
    status: 200,
    contentType: 'application/json',
    body: {
      contentRaw: {
        ...content,
        originalContentTypeName,
        locale,
        ...archivedAndUnpublishedTime,
      },
      contentRenderProps,
      versions: publishedVersions,
      ...(publicPath ? { publicPath } : {}),
    } satisfies Response,
  };
};

const getOriginalContentTypeName = (
  content: Content,
  versions: VersionReferenceEnriched[]
): string | undefined => {
  const linkArray = ['no.nav.navno:external-link', 'no.nav.navno:internal-link'];
  if (!linkArray.includes(content.type)) {
    return undefined;
  }
  const versionType = versions.find((v) => !linkArray.includes(v.type))?.type;
  return versionType && getType(versionType)?.displayName;
};

const getArchivedOrUnpublishedTime = (
  versionKey: string | undefined,
  versions: VersionReferenceEnriched[]
): { unpublishedTime: string } | undefined => {
  const currentVersionIndex = versions.findIndex((v) => v.versionId === versionKey);
  if (currentVersionIndex === -1 || currentVersionIndex === 0) {
    return undefined;
  }

  const nextVersion = versions[currentVersionIndex - 1];

  const unpublishedTime = !nextVersion?.publishFromTime ? nextVersion?.timestamp : undefined;

  return unpublishedTime ? { unpublishedTime } : undefined;
};
