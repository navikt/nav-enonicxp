// XP7: one-off fixes for data which XP 8 refuses to save, but XP 7 accepted. Run on XP 7 before the
// upgrade dump, and remove after the upgrade.

const APP_KEY = 'no-nav-navno';
const APP_DESCRIPTOR_PREFIX = 'no.nav.navno:';

// Not allowed on any content type in XP 8, and not read by backend, frontend or search
export const OBSOLETE_MIXINS = [
    'cmsContent',
    'cmsMenu',
    'cmsStatus',
    'fasetter',
    'menu-item',
    'oldContentType',
    'searchOrder',
];

// Content selectors where older code stored the values as strings. XP 8 requires references.
// Paths are relative to the component config, and may pass through item sets (arrays).
const REFERENCE_FIELDS: Record<string, string[]> = {
    'areapage-situation-card': ['target', 'dummyTarget'],
    'contact-option': [
        'contactOptions.chat.sharedContactInformation',
        'contactOptions.write.sharedContactInformation',
        'contactOptions.call.sharedContactInformation',
    ],
    'product-card': ['targetPage'],
    'product-card-micro': ['card-list.targetPage'],
    'product-card-mini': ['targetPage'],
    'section-with-header': ['icon.icon'],
};

// Deprecated fields which no longer allow any value
const REMOVED_FIELDS: Record<string, string[]> = {
    'contact-option': ['contactOptions.call.phoneNumber'],
};

export type FixCategory = 'mixin' | 'reference' | 'removedField';

export type FixChange = {
    category: FixCategory;
    field: string;
    from: unknown;
};

type NodeRecord = Record<string, any>;

type Component = {
    path: string;
    part?: { descriptor: string; config?: NodeRecord };
    layout?: { descriptor: string; config?: NodeRecord };
};

type FixOptions = {
    // Values which the node index lists as references
    referenceIds: string[];
    toReference: (id: string) => unknown;
};

const toArray = <Type>(value: Type | Type[] | undefined | null): Type[] => {
    if (value === undefined || value === null) {
        return [];
    }
    return Array.isArray(value) ? value : [value];
};

const getAppComponentConfig = (component: Component) => {
    const descriptor = component.part?.descriptor || component.layout?.descriptor;
    if (!descriptor?.startsWith(APP_DESCRIPTOR_PREFIX)) {
        return null;
    }

    const name = descriptor.replace(APP_DESCRIPTOR_PREFIX, '');
    const config = (component.part || component.layout)?.config?.[APP_KEY]?.[name];

    return config ? { name, config: config as NodeRecord } : null;
};

// Calls the callback with every object holding the last segment of the path
const forEachParent = (
    object: NodeRecord,
    path: string,
    callback: (parent: NodeRecord, key: string) => void
) => {
    const segments = path.split('.');
    const key = segments.pop() as string;

    const parents = segments.reduce<NodeRecord[]>(
        (acc, segment) =>
            acc.reduce<NodeRecord[]>(
                (children, parent) =>
                    children.concat(
                        toArray(parent[segment]).filter(
                            (child) => child !== null && typeof child === 'object'
                        )
                    ),
                []
            ),
        [object]
    );

    parents.forEach((parent) => callback(parent, key));
};

const removeObsoleteMixins = (node: NodeRecord, changes: FixChange[]) => {
    const appMixins = node.x?.[APP_KEY];
    if (!appMixins) {
        return;
    }

    OBSOLETE_MIXINS.forEach((mixin) => {
        if (mixin in appMixins) {
            changes.push({
                category: 'mixin',
                field: `x.${APP_KEY}.${mixin}`,
                from: appMixins[mixin],
            });
            delete appMixins[mixin];
        }
    });

    if (Object.keys(appMixins).length === 0) {
        delete node.x[APP_KEY];
    }
};

const fixComponent = (component: Component, options: FixOptions, changes: FixChange[]) => {
    const appComponentConfig = getAppComponentConfig(component);
    if (!appComponentConfig) {
        return;
    }

    const { name, config } = appComponentConfig;
    const fieldPrefix = `components[${component.path}].${name}`;

    toArray(REFERENCE_FIELDS[name]).forEach((path) => {
        forEachParent(config, path, (parent, key) => {
            const values = toArray(parent[key]).map(String);
            if (values.length === 0) {
                return;
            }

            values
                .filter((value) => !options.referenceIds.includes(value))
                .forEach((value) =>
                    changes.push({
                        category: 'reference',
                        field: `${fieldPrefix}.${path}`,
                        from: value,
                    })
                );

            // Values which are already references are rewritten too. This is harmless, and also
            // covers a string value whose id is referenced from somewhere else in the node.
            const references = values.map(options.toReference);
            parent[key] = Array.isArray(parent[key]) ? references : references[0];
        });
    });

    toArray(REMOVED_FIELDS[name]).forEach((path) => {
        forEachParent(config, path, (parent, key) => {
            if (!(key in parent)) {
                return;
            }

            changes.push({
                category: 'removedField',
                field: `${fieldPrefix}.${path}`,
                from: parent[key],
            });
            delete parent[key];
        });
    });
};

// Fixes the node in place, and returns what was changed
export const fixSaveBlockers = (node: NodeRecord, options: FixOptions): FixChange[] => {
    const changes: FixChange[] = [];

    removeObsoleteMixins(node, changes);
    toArray<Component>(node.components).forEach((component) =>
        fixComponent(component, options, changes)
    );

    return changes;
};

// Values in reference fields, which must be looked up in the index before the node is fixed
export const getReferenceFieldValues = (node: NodeRecord) =>
    toArray<Component>(node.components).reduce<string[]>((values, component) => {
        const appComponentConfig = getAppComponentConfig(component);
        if (!appComponentConfig) {
            return values;
        }

        toArray(REFERENCE_FIELDS[appComponentConfig.name]).forEach((path) =>
            forEachParent(appComponentConfig.config, path, (parent, key) =>
                toArray(parent[key]).forEach((value) => {
                    if (!values.includes(String(value))) {
                        values.push(String(value));
                    }
                })
            )
        );

        return values;
    }, []);
