import assert from 'node:assert/strict';
import console from 'node:console';
import { createHash } from 'node:crypto';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { configureSandbox, getConfigOptions } from '../config.mjs';

const hashed = (password) =>
    `{sha512}${createHash('sha512').update(password, 'utf8').digest('hex')}`;

const createSandbox = () => {
    const home = mkdtempSync(join(tmpdir(), 'sandbox-config-'));
    const sandboxPath = join(home, '.enonic', 'sandboxes', 'target');
    mkdirSync(sandboxPath, { recursive: true });
    writeFileSync(join(sandboxPath, '.enonic'), '');
    return { home, sandboxPath, configDirectory: join(sandboxPath, 'home/config') };
};

const addSnapshot = (sandboxPath) => {
    const indexPath = join(sandboxPath, 'home/snapshots/indices/storage-system-repo');
    mkdirSync(indexPath, { recursive: true });
    writeFileSync(join(indexPath, 'segment'), 'x'.repeat(1024));
    writeFileSync(join(sandboxPath, 'home/snapshots/index'), 'snapshot list');
};

const snapshotsPathOf = (sandboxPath) => join(sandboxPath, 'home/snapshots');

test('parses the sandbox and the password flag, and rejects a password value or unknown flags', () => {
    assert.deepEqual(getConfigOptions(['--sandbox', 'target', '--set-password']), {
        sandbox: 'target',
        setPassword: true,
    });
    assert.deepEqual(getConfigOptions(['--sandbox', 'target', '--remove-snapshots']), {
        sandbox: 'target',
        removeSnapshots: true,
    });
    assert.throws(() => getConfigOptions(['--sandbox']), /Invalid argument/);
    assert.throws(() => getConfigOptions(['--password', 'secret']), /Invalid argument/);
});

test('copies only the repo config files, leaving the password alone by default', async () => {
    const { home, configDirectory } = createSandbox();
    try {
        await configureSandbox(
            { sandbox: 'target' },
            { homeDirectory: home, getPassword: () => assert.fail('must not prompt') }
        );
        assert.equal(
            readFileSync(join(configDirectory, 'no.nav.navno.cfg'), 'utf8'),
            readFileSync('config/localhost/no.nav.navno.cfg', 'utf8')
        );
        assert.ok(existsSync(join(configDirectory, 'com.enonic.xp.web.vhost.cfg')));
        assert.ok(existsSync(join(configDirectory, 'com.enonic.xp.content.cfg')));
        assert.ok(existsSync(join(configDirectory, 'com.enonic.app.contentstudio.cfg')));
        assert.equal(existsSync(join(configDirectory, 'com.enonic.xp.cluster.cfg')), false);
        assert.equal(
            existsSync(join(configDirectory, 'com.enonic.xp.app.standardidprovider.cfg')),
            false
        );
        assert.equal(existsSync(join(configDirectory, 'system.properties')), false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('stores the prompted password only with the password flag', async () => {
    const { home, configDirectory } = createSandbox();
    try {
        await configureSandbox(
            { sandbox: 'target', setPassword: true },
            { homeDirectory: home, getPassword: async () => 'synthetic-password' }
        );
        assert.match(
            readFileSync(join(configDirectory, 'system.properties'), 'utf8'),
            new RegExp(`^xp\\.suPassword=\\${hashed('synthetic-password')}$`, 'm')
        );
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('replaces a forgotten password and keeps other properties', async () => {
    const { home, configDirectory } = createSandbox();
    try {
        mkdirSync(configDirectory, { recursive: true });
        writeFileSync(
            join(configDirectory, 'system.properties'),
            'xp.suPassword=old-password\nxp.name=local\n'
        );
        await configureSandbox(
            { sandbox: 'target', setPassword: true },
            { homeDirectory: home, getPassword: async () => 'new-password' }
        );
        assert.equal(
            readFileSync(join(configDirectory, 'system.properties'), 'utf8'),
            `xp.name=local\nxp.suPassword=${hashed('new-password')}\n`
        );
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('rejects a missing sandbox before writing anything', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sandbox-config-'));
    try {
        await assert.rejects(
            configureSandbox({ sandbox: 'missing' }, { homeDirectory: home }),
            /does not exist/
        );
        await assert.rejects(configureSandbox({}, { homeDirectory: home }), /Usage/);
        assert.equal(existsSync(resolve(home, '.enonic/sandboxes/missing')), false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('turns snapshots off when the Snapshotter config is missing, and keeps an existing one', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { home, configDirectory } = createSandbox();
    try {
        await configureSandbox({ sandbox: 'target' }, { homeDirectory: home });
        const config = readFileSync(
            join(configDirectory, 'com.enonic.app.snapshotter.cfg'),
            'utf8'
        );
        assert.match(config, /^snapshot\.hourly\.enabled=false$/m);
        assert.match(config, /^snapshot\.daily\.enabled=false$/m);
        assert.match(config, /^snapshot\.weekly\.enabled=false$/m);

        writeFileSync(
            join(configDirectory, 'com.enonic.app.snapshotter.cfg'),
            'snapshot.hourly.enabled=true\n'
        );
        await configureSandbox({ sandbox: 'target' }, { homeDirectory: home });
        assert.equal(
            readFileSync(join(configDirectory, 'com.enonic.app.snapshotter.cfg'), 'utf8'),
            'snapshot.hourly.enabled=true\n'
        );
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('warns about existing snapshots with the cleanup command', async (t) => {
    t.mock.method(console, 'log', () => {});
    const warn = t.mock.method(console, 'warn', () => {});
    const { home, sandboxPath } = createSandbox();
    try {
        await configureSandbox({ sandbox: 'target' }, { homeDirectory: home });
        assert.equal(warn.mock.callCount(), 0);

        addSnapshot(sandboxPath);
        await configureSandbox({ sandbox: 'target' }, { homeDirectory: home });
        assert.equal(warn.mock.callCount(), 1);
        assert.match(
            warn.mock.calls[0].arguments[0],
            /pnpm sandbox:config --sandbox target --remove-snapshots/
        );
        assert.ok(existsSync(snapshotsPathOf(sandboxPath)));
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('removes snapshots only from a stopped sandbox, and only when confirmed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { home, sandboxPath } = createSandbox();
    try {
        addSnapshot(sandboxPath);
        writeFileSync(join(home, '.enonic/.enonic'), 'running = "target"\n');
        await assert.rejects(
            configureSandbox(
                { sandbox: 'target', removeSnapshots: true },
                { homeDirectory: home, confirm: () => assert.fail('must not prompt') }
            ),
            /Stop sandbox target/
        );
        assert.equal(readdirSync(snapshotsPathOf(sandboxPath)).length, 2);

        writeFileSync(join(home, '.enonic/.enonic'), 'running = ""\n');
        await configureSandbox(
            { sandbox: 'target', removeSnapshots: true },
            { homeDirectory: home, confirm: async () => false }
        );
        assert.equal(readdirSync(snapshotsPathOf(sandboxPath)).length, 2);

        await configureSandbox(
            { sandbox: 'target', removeSnapshots: true },
            { homeDirectory: home, confirm: async () => true }
        );
        assert.deepEqual(readdirSync(snapshotsPathOf(sandboxPath)), []);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
