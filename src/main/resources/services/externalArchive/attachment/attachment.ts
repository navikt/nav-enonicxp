import { Request, Response } from '@enonic-types/core';
import { ByteSource } from '/lib/xp/node';
import { getLayersData, isValidLocale } from '../../../lib/localization/layers-data';
import { getRepoConnection } from '../../../lib/repos/repo-utils';
import { isContentAwaitingPrepublish } from '../../../lib/utils/content-utils';
import { ContentNode } from '../../../types/content-types/content-config';
import { runInContext } from '../../../lib/context/run-in-context';
import { logger } from '../../../lib/utils/logging';

type VersionBinaryReader = {
    readBinary: (nodeId: string, versionId: string, binaryReference: string) => ByteSource | null;
};

// lib-node's getBinary has no version parameter in XP 7. It reads the binary from the node as it is now, which
// gives the current file for an older version. The Java bean reads it from the requested version.
const getVersionBinary = (
    repoId: string,
    nodeId: string,
    versionId: string,
    binaryReference: string
) =>
    runInContext({ repository: repoId, branch: 'draft', asAdmin: true }, () => {
        const reader = __.newBean(
            'no.nav.navno.externalarchive.VersionBinaryReader'
        ) as VersionBinaryReader;
        return reader.readBinary(nodeId, versionId, binaryReference);
    });

// Note: This assumes a content will only have 0 or 1 attachments.
// A content could have multiple attachments, if we used the AttachmentUploader input type in any of our content types.
// We don't use this atm, and it's unlikely we will in the forseeable future. But if we do, implement accordingly :D
export const externalArchiveAttachmentService = (req: Request): Response => {
    const id = req.params.id as string;
    const versionId = req.params.versionId as string;
    const locale = req.params.locale as string;

    if (!id || !locale || !versionId) {
        return {
            status: 400,
            contentType: 'application/json',
            body: {
                msg: 'Parameters id, versionId and locale are required',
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

    const repoId = getLayersData().localeToRepoIdMap[locale];
    const repo = getRepoConnection({
        branch: 'draft',
        repoId,
        asAdmin: true,
    });

    const content = repo.get<ContentNode>({ key: id, versionId });
    // A version scheduled for publishing is not public until it is published
    if (!content || isContentAwaitingPrepublish(content)) {
        return {
            status: 404,
            contentType: 'application/json',
            body: {
                msg: `Content not found for ${id}/${locale}/${versionId}`,
            },
        };
    }

    const { attachment } = content;
    if (!attachment || Array.isArray(attachment)) {
        return {
            status: 404,
            contentType: 'application/json',
            body: {
                msg: `Content on ${id}/${locale}/${versionId} does not have a supported single attachment`,
            },
        };
    }

    let binary: ByteSource | null;
    try {
        binary = getVersionBinary(repoId, content._id, versionId, attachment.binary);
    } catch (e) {
        // For example when the blob store doesn't have the bytes of this version. Without the catch, XP answers
        // with the error page of the site, and the reason is only in the log.
        logger.error(`Failed to read binary from ${id}/${locale}/${versionId}: ${e}`);
        return {
            status: 500,
            contentType: 'application/json',
            body: {
                msg: `Failed to read binary from ${id}/${locale}/${versionId}: ${e}`,
            },
        };
    }

    if (!binary) {
        return {
            status: 500,
            contentType: 'application/json',
            body: {
                msg: `Failed to fetch binary from ${id}/${locale}/${versionId}`,
            },
        };
    }

    return {
        status: 200,
        contentType: attachment.mimeType,
        body: binary,
        headers: {
            'Content-Disposition': `attachment; filename="${attachment.name}"`,
        },
    };
};
