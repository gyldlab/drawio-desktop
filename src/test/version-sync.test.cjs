const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function fixture(t, editorVersion = '31.7.0', scripts = null)
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-version-sync-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fs.mkdirSync(path.join(dir, 'drawio'));
    fs.mkdirSync(path.join(dir, 'src/main'), {recursive: true});
    fs.copyFileSync(path.resolve(__dirname, '../../sync.cjs'), path.join(dir, 'sync.cjs'));
    const manifest = {name: 'draw.io', version: '31.7.0', dependencies: {example: '^1.0.0'}};
    if (scripts) manifest.scripts = scripts;
    const lockRoot = {...manifest};
    delete lockRoot.scripts;
    const lock = {name: 'draw.io', version: '31.7.0', lockfileVersion: 3, packages: {
        '': lockRoot, 'node_modules/example': {version: '1.2.3', integrity: 'fixture'}
    }};
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'drawio/VERSION'), editorVersion + '\n');
    fs.writeFileSync(path.join(dir, 'src/main/disableUpdate.js'), 'export function disableUpdate() { return false;}');
    return {dir, manifest, lock,
        read: rel => fs.readFileSync(path.join(dir, rel), 'utf8'),
        run: (...args) => spawnSync(process.execPath, [path.join(dir, 'sync.cjs'), ...args], {cwd: dir, encoding: 'utf8'}),
        runBunAlias: (...args) => spawnSync(process.execPath, ['run', 'sync:bun', ...args], {
            cwd: dir, encoding: 'utf8',
            env: {...process.env, PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH ?? '')}
        })};
}

test('an unchanged editor version preserves all reviewed metadata bytes', t =>
{
    const f = fixture(t);
    const paths = ['package.json', 'package-lock.json', 'src/main/disableUpdate.js'];
    const before = paths.map(f.read);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(paths.map(f.read), before);
});

test('version sync updates manifest and lock-root version without resolving dependencies', t =>
{
    const f = fixture(t, '31.7.1');
    const result = f.run('disableUpdate');
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(f.read('package.json'));
    const lock = JSON.parse(f.read('package-lock.json'));
    assert.deepEqual(manifest, {...f.manifest, version: '31.7.1'});
    assert.deepEqual(lock, {...f.lock, version: '31.7.1', packages: {
        ...f.lock.packages, '': {...f.lock.packages[''], version: '31.7.1'}
    }});
    assert.equal(f.read('src/main/disableUpdate.js'), 'export function disableUpdate() { return true;}');
    const before = ['package.json', 'package-lock.json', 'src/main/disableUpdate.js'].map(f.read);
    assert.equal(f.run('disableUpdate').status, 0);
    assert.deepEqual(['package.json', 'package-lock.json', 'src/main/disableUpdate.js'].map(f.read), before);
});

test('Bun sync alias matches direct Bun execution with Windows metadata', t =>
{
    if (!process.versions.bun)
    {
        t.skip('Bun-specific sync alias contract');
        return;
    }

    const scripts = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')).scripts;
    assert.equal(scripts['sync:bun'], 'bun ./sync.cjs');
    const direct = fixture(t, '31.7.1', {'sync:bun': scripts['sync:bun']});
    const alias = fixture(t, '31.7.1', {'sync:bun': scripts['sync:bun']});
    const metadata = ['package.json', 'package-lock.json'];

    for (const f of [direct, alias])
    {
        for (const rel of metadata)
        {
            fs.writeFileSync(path.join(f.dir, rel), '\uFEFF' + f.read(rel).replace(/\n/g, '\r\n'));
        }
    }

    const directResult = direct.run('disableUpdate');
    const aliasResult = alias.runBunAlias('disableUpdate');
    assert.equal(directResult.status, 0, directResult.stderr);
    assert.equal(aliasResult.status, 0, aliasResult.stderr);

    const paths = [...metadata, 'src/main/disableUpdate.js'];
    assert.deepEqual(paths.map(alias.read), paths.map(direct.read),
        'bun run sync:bun must match direct Bun sync output byte-for-byte');
    for (const rel of metadata)
    {
        const source = alias.read(rel);
        assert.ok(source.startsWith('\uFEFF'));
        assert.ok(source.endsWith('\r\n'));
        assert.ok(!source.replace(/\r\n/g, '').includes('\n'));
        assert.equal(JSON.parse(source.slice(1)).version, '31.7.1');
    }
    assert.equal(alias.read('src/main/disableUpdate.js'),
        'export function disableUpdate() { return true;}');
});

test('invalid editor version does not modify either metadata file', t =>
{
    const f = fixture(t, 'invalid');
    const before = ['package.json', 'package-lock.json', 'src/main/disableUpdate.js'].map(f.read);
    assert.notEqual(f.run().status, 0);
    assert.deepEqual(['package.json', 'package-lock.json', 'src/main/disableUpdate.js'].map(f.read), before);
});

test('update mode can change without rewriting version metadata', t =>
{
    const f = fixture(t);
    const before = ['package.json', 'package-lock.json'].map(f.read);
    assert.equal(f.run('disableUpdate').status, 0);
    assert.equal(f.read('src/main/disableUpdate.js'), 'export function disableUpdate() { return true;}');
    assert.deepEqual(['package.json', 'package-lock.json'].map(f.read), before);
    assert.equal(f.run().status, 0);
    assert.equal(f.read('src/main/disableUpdate.js'), 'export function disableUpdate() { return false;}');
    assert.deepEqual(['package.json', 'package-lock.json'].map(f.read), before);
});

test('inconsistent lock root fails before changing application metadata', t =>
{
    const f = fixture(t, '31.7.1');
    fs.writeFileSync(path.join(f.dir, 'package-lock.json'), JSON.stringify({
        ...f.lock, packages: {...f.lock.packages, '': {...f.lock.packages[''], name: 'other-app'}}
    }));
    const paths = ['package.json', 'package-lock.json', 'src/main/disableUpdate.js'];
    const before = paths.map(f.read);
    assert.notEqual(f.run().status, 0);
    assert.deepEqual(paths.map(f.read), before);
});

test('missing or invalid package identities fail without rewriting metadata', t =>
{
    const f = fixture(t, '31.7.1');
    const paths = ['package.json', 'package-lock.json', 'src/main/disableUpdate.js'];
    for (const [manifest, lock] of [
        [{}, {packages: {'': {}}}],
        [{name: ' '}, {name: ' ', packages: {'': {name: ' '}}}],
        [[], {packages: {'': {}}}],
        [null, null]
    ])
    {
        fs.writeFileSync(path.join(f.dir, 'package.json'), JSON.stringify(manifest));
        fs.writeFileSync(path.join(f.dir, 'package-lock.json'), JSON.stringify(lock));
        const before = paths.map(f.read);
        assert.notEqual(f.run().status, 0);
        assert.deepEqual(paths.map(f.read), before);
    }
});

test('version sync preserves Windows JSON encoding and line endings', t =>
{
    const f = fixture(t, '31.7.1');
    for (const rel of ['package.json', 'package-lock.json'])
    {
        fs.writeFileSync(path.join(f.dir, rel), '\uFEFF' + f.read(rel).replace(/\n/g, '\r\n'));
    }
    assert.equal(f.run().status, 0);
    for (const rel of ['package.json', 'package-lock.json'])
    {
        const source = f.read(rel);
        assert.ok(source.startsWith('\uFEFF'));
        assert.ok(source.endsWith('\r\n'));
        assert.ok(!source.replace(/\r\n/g, '').includes('\n'));
        assert.equal(JSON.parse(source.slice(1)).version, '31.7.1');
    }
});
