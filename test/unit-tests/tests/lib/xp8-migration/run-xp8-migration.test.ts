const mockFixNodeNames = jest.fn(() => 'Nodenavn');
const mockFixSaveBlockers = jest.fn(() => 'Innhold');

jest.mock('@navno-app/lib/utils/logging', () => ({
    logger: { info: jest.fn(), error: jest.fn() },
}));
jest.mock('@navno-app/lib/xp8-migration/run-node-name-fixes', () => ({
    fixXp8NodeNames: mockFixNodeNames,
}));
jest.mock('@navno-app/lib/xp8-migration/run-save-blocker-fixes', () => ({
    fixXp8SaveBlockers: mockFixSaveBlockers,
}));

import { runXp8Migration } from '@navno-app/lib/xp8-migration/run-xp8-migration';

const FOLLOW_UP =
    'Kjør nå «Oppdater alle dokumenter for eksternt søk» og «Oppretter scheduler-jobs';

describe('runXp8Migration', () => {
    test('asks for the follow-up jobs after a real run, also when it fails', () => {
        expect(runXp8Migration({ dryRun: false }).startsWith(FOLLOW_UP)).toBe(true);

        mockFixSaveBlockers.mockImplementationOnce(() => {
            throw new Error('Feil: 1');
        });
        expect(() => runXp8Migration({ dryRun: false })).toThrow(FOLLOW_UP);
    });

    test('says once, first, that a dry run changed nothing, and does not ask for the follow-up jobs', () => {
        expect(runXp8Migration({ dryRun: true })).toBe(
            'Prøvekjøring, ingenting er endret.\n\nNodenavn\n\nInnhold'
        );
    });

    test('starts with the dry run text also when the node name fixes fail', () => {
        mockFixNodeNames.mockImplementationOnce(() => {
            throw new Error('Feil: 1');
        });

        expect(() => runXp8Migration({ dryRun: true })).toThrow(
            'Prøvekjøring, ingenting er endret.\n\nFeil: 1'
        );
        expect(mockFixSaveBlockers).not.toHaveBeenCalled();
    });
});
