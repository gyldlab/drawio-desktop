const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {readContract, checkNodeContract} = require('../../build/check-node.cjs');

const contract = {engine: '>=24.0.0', lockEngine: '>=24.0.0', selector: '24'};

test('checked-in Node declarations agree with the build baseline', () =>
{
    assert.deepEqual(readContract(path.resolve(__dirname, '../..')), contract);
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
