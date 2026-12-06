const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {readContract, checkNodeContract, standaloneNodeVersion} = require('../../build/check-node.cjs');

const contract = {engine: '>=24.0.0', lockEngine: '>=24.0.0', selector: '24'};

test('checked-in Node declarations agree with the build baseline', () =>
{
    assert.deepEqual(readContract(path.resolve(__dirname, '../..')), contract);
});

test('Windows UTF-8 BOM and CRLF metadata retain the same Node contract', t =>
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-node-contract-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const files = {
        'package.json': {engines: {node: contract.engine}},
        'package-lock.json': {packages: {'': {engines: {node: contract.lockEngine}}}}
    };
    for (const [name, value] of Object.entries(files))
    {
        fs.writeFileSync(path.join(root, name), '\uFEFF' + JSON.stringify(value, null, 2).replace(/\n/g, '\r\n') + '\r\n');
    }
    fs.writeFileSync(path.join(root, '.nvmrc'), '\uFEFF24\r\n');
    const paths = [...Object.keys(files), '.nvmrc'];
    const before = paths.map(name => fs.readFileSync(path.join(root, name)));
    assert.deepEqual(readContract(root), contract);
    assert.equal(checkNodeContract(readContract(root), '24.23.0').matchesBaseline, true);
    assert.deepEqual(paths.map(name => fs.readFileSync(path.join(root, name))), before);

    // Encoding support must not permit a conflicting or invalid declaration.
    fs.writeFileSync(path.join(root, 'package-lock.json'), '\uFEFF' + JSON.stringify({packages: {'': {engines: {node: '>=22.0.0'}}}}));
    assert.throws(() => checkNodeContract(readContract(root), '24.23.0'), /contract mismatch/);
    fs.writeFileSync(path.join(root, 'package-lock.json'), '\uFEFF{');
    assert.throws(() => readContract(root), SyntaxError);
});

test('Bun aliases preserve Node commands and the complete application test list', () =>
{
    const root = path.resolve(__dirname, '../..');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts.sync, 'node ./sync.cjs');
    assert.equal(pkg.scripts['sync:bun'], 'bun ./sync.cjs');

    const nodeTest = /^node --test (.+)$/.exec(pkg.scripts.test ?? '');
    const bunTest = /^bun test (.+)$/.exec(pkg.scripts['test:bun'] ?? '');
    assert.ok(nodeTest, 'the original Node test command remains available');
    assert.ok(bunTest, 'the Bun test command is available');
    const nodeFiles = nodeTest[1].trim().split(/\s+/);
    const bunFiles = bunTest[1].trim().split(/\s+/);
    assert.deepEqual(bunFiles.slice(0, nodeFiles.length), nodeFiles,
        'Bun retains the existing Node test list and order');
    const testFiles = fs.readdirSync(path.join(root, 'src/test'))
        .filter(file => /\.test\.(?:js|cjs)$/.test(file))
        .map(file => 'src/test/' + file).sort();
    assert.deepEqual([...bunFiles].sort(), testFiles, 'Bun runs every unit test file');
    assert.equal(new Set(bunFiles).size, bunFiles.length, 'no duplicate test entries');
});

test('build workflows share the version selector and check it before installing', () =>
{
    const root = path.resolve(__dirname, '../..');
    for (const name of ['electron-builder-win.yml', 'electron-builder.yml',
        'personal-build.yml', 'prepare-release.yml'])
    {
        const workflow = fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
        const selector = workflow.match(/^[ \t]*node-version-file:[ \t]*'\.nvmrc'[ \t]*$/m);
        const preflight = workflow.match(/^[ \t]*run:[ \t]*npm run check:node[ \t]*$/m);
        const installs = [...workflow.matchAll(/^[ \t]*npm (ci|install)(?=[ \t]|\r?$)[^\r\n]*/gm)];
        assert.equal(installs.length, 1, name + ': expected one dependency installation command');
        const install = installs[0];
        const verb = name === 'prepare-release.yml' ? 'install' : 'ci';
        assert.equal(install[1], verb, name + ': preserve lockfile install mode');
        assert.ok(install[0].trim().split(/\s+/).includes('--engine-strict'),
            name + ': enforce dependency engine ranges');
        assert.ok(selector, name + ': missing shared Node selector');
        assert.doesNotMatch(workflow, /^[ \t]*node-version:/m, name + ': independent Node selector');
        assert.ok(preflight && install && selector.index < preflight.index &&
            preflight.index < install.index, name + ': preflight must precede installation');
    }
});

test('older Node releases fail the prerequisite', () =>
{
    for (const version of ['20.19.0', '22.12.0', '23.9.0'])
    {
        assert.throws(() => checkNodeContract(contract, version), /does not meet/);
    }
});

test('Node 24 meets the minimum and matches the build baseline', () =>
{
    assert.deepEqual(checkNodeContract(contract, '24.0.0'),
        {version: '24.0.0', baseline: '24', matchesBaseline: true});
    assert.equal(checkNodeContract(contract, '24.11.1').matchesBaseline, true);
});

test('newer Node meets the minimum but is not the build baseline', () =>
{
    assert.deepEqual(checkNodeContract(contract, '25.2.1'),
        {version: '25.2.1', baseline: '24', matchesBaseline: false});
});

test('inconsistent declarations fail instead of selecting a version', () =>
{
    assert.throws(() => checkNodeContract({...contract, selector: '20'}, '24.0.0'), /contract mismatch/);
    assert.throws(() => checkNodeContract({...contract, lockEngine: '>=22.12.0'}, '24.0.0'), /contract mismatch/);
    assert.throws(() => checkNodeContract({...contract, engine: '>=22.12.0'}, '24.0.0'), /contract mismatch/);
});

test('unrecognized or prerelease version is not treated as supported', () =>
{
    for (const version of ['unknown', '24', '24.0.0-rc.1'])
    {
        assert.throws(() => checkNodeContract(contract, version), /does not meet/);
    }
});


test('compatibility runtime version fields do not qualify standalone Node', () =>
{
    assert.equal(standaloneNodeVersion({node: '24.23.0'}), '24.23.0');
    assert.throws(() => standaloneNodeVersion({bun: '1.4.4', node: '26.3.0'}), /requires standalone Node/);
    assert.throws(() => standaloneNodeVersion({electron: '44.12.1', node: '24.23.0'}), /requires standalone Node/);
});
