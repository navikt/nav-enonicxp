import macroLib from '/lib/guillotine/macro';
import { CreationCallback } from '../../utils/creation-callback-utils';
import { decode } from '/assets/html-entities/2.5.2/lib';

const htmlTag = /<\/?[a-z][\w:-]*[\s/>]/i;

export const macroAlertboxCallback: CreationCallback = (context, params) => {
    params.fields.body.resolve = (env) => {
        // XP extracts the text between the macro delimiters, including any partial paragraphs
        // that wrapped the delimiters. Remove those without touching complete paragraphs.
        const body = (env.source.body as string | null | undefined)
            ?.replace(/^\s*(?:<br\s*\/?>\s*)*<\/p>/i, '')
            .replace(/<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br\s*\/?>)*$/i, '')
            .trim();

        if (!body) {
            return body;
        }

        // The macro editor entity-encodes its HTML. Do not decode entities in raw HtmlArea markup.
        const decodedBody = htmlTag.test(body) ? body : decode(body);
        const html = htmlTag.test(decodedBody) ? decodedBody : body;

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
