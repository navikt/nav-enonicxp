import {
    fixSaveBlockers,
    getReferenceFieldValues,
} from '@navno-app/lib/xp8-migration/save-blocker-fixes';

const toReference = (id: string) => ({ reference: id });

const part = (path: string, name: string, config: Record<string, unknown>) => ({
    type: 'part',
    path,
    part: { descriptor: `no.nav.navno:${name}`, config: { 'no-nav-navno': { [name]: config } } },
});

describe('fixSaveBlockers', () => {
    test('removes mixins XP 8 does not allow, and keeps the others', () => {
        const node = {
            x: {
                'no-nav-navno': {
                    cmsContent: { contentKey: '353364' },
                    searchOrder: {},
                    previewOnly: { previewOnly: false },
                },
            },
        };

        const changes = fixSaveBlockers(node, { referenceIds: [], toReference });

        expect(node.x).toEqual({ 'no-nav-navno': { previewOnly: { previewOnly: false } } });
        expect(changes).toEqual([
            {
                category: 'mixin',
                field: 'x.no-nav-navno.cmsContent',
                from: { contentKey: '353364' },
            },
            { category: 'mixin', field: 'x.no-nav-navno.searchOrder', from: {} },
        ]);
    });

    test('removes the app key when no mixins are left', () => {
        const node = { x: { 'no-nav-navno': { fasetter: {} }, 'other-app': { mixin: {} } } };

        fixSaveBlockers(node, { referenceIds: [], toReference });

        expect(node.x).toEqual({ 'other-app': { mixin: {} } });
    });

    test('turns strings in content selectors into references, also in item sets', () => {
        const node = {
            components: [
                part('/pageContent/0/content/2', 'product-card-mini', {
                    targetPage: '29987e18-08a3-4c6b-9ee3-6acbd226a597',
                }),
                part('/topPageContent/0/content/1', 'product-card-micro', {
                    'card-list': [{ targetPage: 'string-id' }, { targetPage: 'reference-id' }],
                }),
            ],
        };

        const changes = fixSaveBlockers(node, { referenceIds: ['reference-id'], toReference });

        expect(node.components[0].part.config['no-nav-navno']['product-card-mini']).toEqual({
            targetPage: { reference: '29987e18-08a3-4c6b-9ee3-6acbd226a597' },
        });
        expect(node.components[1].part.config['no-nav-navno']['product-card-micro']).toEqual({
            'card-list': [
                { targetPage: { reference: 'string-id' } },
                { targetPage: { reference: 'reference-id' } },
            ],
        });
        // Values which already are references are not reported as changes
        expect(changes).toEqual([
            {
                category: 'reference',
                field: 'components[/pageContent/0/content/2].product-card-mini.targetPage',
                from: '29987e18-08a3-4c6b-9ee3-6acbd226a597',
            },
            {
                category: 'reference',
                field: 'components[/topPageContent/0/content/1].product-card-micro.card-list.targetPage',
                from: 'string-id',
            },
        ]);
    });

    test('fixes the icon in section-with-header layouts', () => {
        const node = {
            components: [
                {
                    type: 'layout',
                    path: '/pageContent/0',
                    layout: {
                        descriptor: 'no.nav.navno:section-with-header',
                        config: {
                            'no-nav-navno': {
                                'section-with-header': { icon: { icon: 'icon-id', size: 0 } },
                            },
                        },
                    },
                },
            ],
        };

        const changes = fixSaveBlockers(node, { referenceIds: [], toReference });

        expect(
            node.components[0].layout.config['no-nav-navno']['section-with-header'].icon
        ).toEqual({ icon: { reference: 'icon-id' }, size: 0 });
        expect(changes).toHaveLength(1);
    });

    test('removes phoneNumber from contact-option, and fixes the shared contact information', () => {
        const config = {
            contactOptions: {
                _selected: 'call',
                call: { sharedContactInformation: 'contact-id', phoneNumber: '55 55 33 33' },
                chat: {},
            },
        };
        const node = { components: [part('/pageContent/6/flexcols/0', 'contact-option', config)] };

        const changes = fixSaveBlockers(node, { referenceIds: [], toReference });

        expect(config.contactOptions).toEqual({
            _selected: 'call',
            call: { sharedContactInformation: { reference: 'contact-id' } },
            chat: {},
        });
        expect(changes.map((change) => change.category)).toEqual(['reference', 'removedField']);
        expect(changes[1]).toEqual({
            category: 'removedField',
            field: 'components[/pageContent/6/flexcols/0].contact-option.contactOptions.call.phoneNumber',
            from: '55 55 33 33',
        });
    });

    test('leaves nodes without blockers unchanged', () => {
        const node = {
            x: { 'no-nav-navno': { previewOnly: {} } },
            components: [
                part('/main/0', 'contact-option', {
                    contactOptions: { _selected: 'chat', chat: {} },
                }),
                {
                    type: 'part',
                    path: '/main/1',
                    part: {
                        descriptor: 'other.app:product-card',
                        config: { 'other-app': { 'product-card': { targetPage: 'x' } } },
                    },
                },
            ],
        };
        const original = JSON.parse(JSON.stringify(node));

        const changes = fixSaveBlockers(node, { referenceIds: [], toReference });

        expect(changes).toEqual([]);
        expect(node).toEqual(original);
    });
});

describe('getReferenceFieldValues', () => {
    test('returns each value in the reference fields once', () => {
        const node = {
            components: [
                part('/a', 'product-card', { targetPage: 'id-1' }),
                part('/b', 'product-card-micro', {
                    'card-list': [{ targetPage: 'id-2' }, { targetPage: 'id-1' }],
                }),
                part('/c', 'contact-option', {
                    contactOptions: { call: { phoneNumber: '55 55 33 33' } },
                }),
            ],
        };

        expect(getReferenceFieldValues(node)).toEqual(['id-1', 'id-2']);
    });
});
