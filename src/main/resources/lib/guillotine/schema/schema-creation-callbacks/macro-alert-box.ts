import macroLib from '/lib/guillotine/macro';
import { CreationCallback } from '../../utils/creation-callback-utils';
import { decode } from '/assets/html-entities/2.5.2/lib';
import { logger } from '../../../utils/logging';

const htmlTag = /<\/?[a-z][\w:-]*[\s/>]/i;
const openingMarkerParagraphEnd = /^\s*(?:<br\s*\/?>\s*)*<\/p>/i;
const closingMarkerParagraphStart = /<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br\s*\/?>)*$/i;

const prepareAlertBoxBodyHtml = (body: string): string => {
    // XP takes everything between short code [alert-box] and [/alert-box] as the body.
    // Wrong: <p>[alert-box]</p><p>Content</p><p><br>[/alert-box]</p>
    // Correct: </p><p>Content</p><p><br>
    const bodyWithoutOpeningWrapper = body.replace(openingMarkerParagraphEnd, '');
    const bodyWithoutMarkerWrappers = bodyWithoutOpeningWrapper
        .replace(closingMarkerParagraphStart, '')
        .trim();

    // If there are already HTML tags in the body, we assume it was entered directly
    // in the HtmlArea and do not decode it.
    if (htmlTag.test(bodyWithoutMarkerWrappers)) {
        return bodyWithoutMarkerWrappers;
    }

    const decodedBody = decode(bodyWithoutMarkerWrappers);
    return htmlTag.test(decodedBody) ? decodedBody : bodyWithoutMarkerWrappers;
};

export const macroAlertboxCallback: CreationCallback = (context, params) => {
    params.fields.body.resolve = (env) => {
        const body: unknown = env.source.body;
        if (body === null || body === undefined) {
            return body;
        }
        if (typeof body !== 'string') {
            logger.warning(`Expected a string for alert-box macro body, got ${typeof body}`);
            return null;
        }

        const html = prepareAlertBoxBodyHtml(body);
        if (!html) {
            return html;
        }

        const processedHtml = macroLib.processHtml({
            type: 'server',
            value: html,
        });

        // Htmlareas are not properly typed as richtext by guillotine when used in
        // macros (type will be a plain String). Therefore we return only the processedHtml string
        // rather than the whole object from processHtml. This will exclude macro and image data,
        // however we don't allow images or nested macros in this particular macro anyway.
        return processedHtml.processedHtml;
    };
};
